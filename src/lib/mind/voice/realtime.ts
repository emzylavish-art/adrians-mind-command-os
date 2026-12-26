/** Server-side helpers for xAI realtime ephemeral client secrets. Docs: POST /v1/realtime/client_secrets with XAI_API_KEY. */

import { clampWithoutSplitSurrogate, MAX_RAW_VOICE_TRANSCRIPT_CHARS, MAX_VOICE_TRANSCRIPT_CHARS, stripControlChars } from "./limits.ts";
import { createRequestSignal } from "./request-signal.ts";
import { MAX_AUDIO_DECODED_BYTES, sanitizeAudioFilename } from "./voice-input.ts";

const DEFAULT_REALTIME_MODEL = "grok-voice-latest";
const DEFAULT_EXPIRES_SECONDS = 300;
const MIN_EXPIRES_SECONDS = 10;
const MAX_EXPIRES_SECONDS = 3600;
const DEFAULT_SECRET_TIMEOUT_MS = 15_000;
const DEFAULT_STT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
export const MAX_REALTIME_API_KEY_CHARS = 4_096;
export const MAX_REALTIME_SECRET_CHARS = 4_096;
export const MAX_REALTIME_MODEL_CHARS = 128;
const INVALID_HEADER_KEY_RE = /[\u0000-\u0020\u007F-\uFFFF]/;
const INVALID_WS_TOKEN_RE = /[\u0000-\u001F\u007F-\uFFFF\s,]/;

export type ClientSecretResult =
  | { ok: true; value: string; expiresAt: number }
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

function freezeResult<T extends object>(result: T): T {
  return Object.freeze(result);
}

function normalizeApiKey(raw: string | undefined): string {
  if (typeof raw !== "string" || raw.length > MAX_REALTIME_API_KEY_CHARS) return "";
  const trimmed = raw.trim();
  if (!trimmed || INVALID_HEADER_KEY_RE.test(trimmed)) return "";
  return trimmed;
}

function normalizeExpiresSeconds(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return DEFAULT_EXPIRES_SECONDS;
  return Math.min(MAX_EXPIRES_SECONDS, Math.max(MIN_EXPIRES_SECONDS, Math.floor(raw)));
}

function normalizeTimeoutMs(raw: number | undefined, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(1, Math.min(MAX_TIMEOUT_MS, Math.trunc(raw)));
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

export function realtimeWsUrl(model = DEFAULT_REALTIME_MODEL): string {
  const normalized =
    typeof model === "string" && model.length <= MAX_REALTIME_MODEL_CHARS
      ? stripControlChars(model).trim()
      : "";
  return `wss://api.x.ai/v1/realtime?model=${encodeURIComponent(normalized || DEFAULT_REALTIME_MODEL)}`;
}

export function browserWsProtocols(ephemeralValue: string): string[] {
  if (typeof ephemeralValue !== "string" || ephemeralValue.length > MAX_REALTIME_SECRET_CHARS) return [];
  const normalized = stripControlChars(ephemeralValue).trim();
  if (!normalized || INVALID_WS_TOKEN_RE.test(normalized)) return [];
  return [`xai-client-secret.${normalized}`];
}

export async function mintRealtimeClientSecret(input: {
  apiKey: string | undefined;
  fetch: typeof fetch;
  expiresSeconds?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<ClientSecretResult> {
  if (!input || typeof input !== "object") {
    return freezeResult({
      ok: false,
      error: "No XAI_API_KEY is configured on the server. An ephemeral realtime client secret was not minted. Live voice is not connected.",
    });
  }
  const signal = safeReadProp<AbortSignal>(input, "signal");
  if (isSignalAborted(signal)) {
    return freezeResult({ ok: false, error: "Voice start canceled." });
  }
  const apiKey = normalizeApiKey(safeReadProp<string>(input, "apiKey"));
  if (!apiKey) {
    return freezeResult({
      ok: false,
      error: "No XAI_API_KEY is configured on the server. An ephemeral realtime client secret was not minted. Live voice is not connected.",
    });
  }
  const fetchFn = safeReadProp<typeof fetch>(input, "fetch");
  if (typeof fetchFn !== "function") {
    return freezeResult({ ok: false, error: "The realtime client-secret endpoint could not be reached. Live voice is not connected." });
  }
  const expiresSeconds = normalizeExpiresSeconds(safeReadProp<number>(input, "expiresSeconds"));
  const timeoutMs = normalizeTimeoutMs(safeReadProp<number>(input, "timeoutMs"), DEFAULT_SECRET_TIMEOUT_MS);
  const reqSignal = createRequestSignal(timeoutMs, signal);
  try {
    const response = await fetchFn("https://api.x.ai/v1/realtime/client_secrets", {
      method: "POST",
      signal: reqSignal.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expires_after: { seconds: expiresSeconds } }),
    });
    if (isSignalAborted(signal)) {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: "Voice start canceled." });
    }
    if (!response || typeof response !== "object") {
      return freezeResult({ ok: false, error: "The realtime client-secret endpoint could not be reached. Live voice is not connected." });
    }
    const responseOk = response.ok;
    const responseStatus = response.status;
    if (responseOk !== true) {
      safeCancelBody(response);
      return freezeResult({
        ok: false,
        error: `The realtime client-secret endpoint returned ${formatHttpStatus(responseStatus)}. Live voice is not connected. Nothing was invented.`,
      });
    }
    const jsonFn = response.json;
    if (typeof jsonFn !== "function") {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: "The realtime client-secret endpoint could not be reached. Live voice is not connected." });
    }
    const payload: unknown = await jsonFn.call(response);
    if (isSignalAborted(signal)) {
      return freezeResult({ ok: false, error: "Voice start canceled." });
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return freezeResult({ ok: false, error: "The realtime client-secret response had no value. Live voice is not connected." });
    }
    const rawValue = safeReadProp<unknown>(payload, "value");
    const value =
      typeof rawValue === "string" && rawValue.length <= MAX_REALTIME_SECRET_CHARS
        ? stripControlChars(rawValue).trim()
        : "";
    if (!value || INVALID_WS_TOKEN_RE.test(value)) {
      return freezeResult({ ok: false, error: "The realtime client-secret response had no value. Live voice is not connected." });
    }
    const rawExpiresAt = safeReadProp<unknown>(payload, "expires_at");
    const expiresAt =
      typeof rawExpiresAt === "number" && Number.isFinite(rawExpiresAt) && rawExpiresAt > 0
        ? rawExpiresAt
        : 0;
    return freezeResult({ ok: true, value, expiresAt });
  } catch {
    if (isSignalAborted(signal)) {
      return freezeResult({ ok: false, error: "Voice start canceled." });
    }
    return freezeResult({ ok: false, error: "The realtime client-secret endpoint could not be reached. Live voice is not connected." });
  } finally {
    reqSignal.cleanup();
  }
}

export async function transcribeWithXai(input: {
  apiKey: string | undefined;
  fetch: typeof fetch;
  bytes: ArrayBuffer;
  filename?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (!input || typeof input !== "object") {
    return freezeResult({
      ok: false,
      error: "No XAI_API_KEY is configured on the server. Provider STT was not called. Use browser speech recognition as a labeled fallback.",
    });
  }
  const signal = safeReadProp<AbortSignal>(input, "signal");
  if (isSignalAborted(signal)) {
    return freezeResult({ ok: false, error: "Provider STT was canceled. Nothing was transcribed." });
  }
  const apiKey = normalizeApiKey(safeReadProp<string>(input, "apiKey"));
  if (!apiKey) {
    return freezeResult({
      ok: false,
      error: "No XAI_API_KEY is configured on the server. Provider STT was not called. Use browser speech recognition as a labeled fallback.",
    });
  }
  const bytes = safeReadProp<unknown>(input, "bytes");
  const byteLength = bytes instanceof ArrayBuffer ? safeReadProp<number>(bytes, "byteLength") : undefined;
  if (!(bytes instanceof ArrayBuffer) || typeof byteLength !== "number" || byteLength === 0) {
    return freezeResult({ ok: false, error: "No audio was recorded. Nothing was transcribed." });
  }
  if (byteLength > MAX_AUDIO_DECODED_BYTES) {
    return freezeResult({ ok: false, error: "Audio recording is too large to transcribe. Nothing was transcribed." });
  }
  const fetchFn = safeReadProp<typeof fetch>(input, "fetch");
  if (typeof fetchFn !== "function") {
    return freezeResult({ ok: false, error: "Provider STT could not be reached. Nothing was transcribed." });
  }
  const rawFilename = safeReadProp<string>(input, "filename");
  const timeoutMs = normalizeTimeoutMs(safeReadProp<number>(input, "timeoutMs"), DEFAULT_STT_TIMEOUT_MS);
  const reqSignal = createRequestSignal(timeoutMs, signal);
  try {
    const form = new FormData();
    form.append("model", "grok-voice-transcribe-2.0");
    const filename = sanitizeAudioFilename(rawFilename ?? "note.webm", "audio/webm");
    form.append("file", new Blob([bytes]), filename);
    const response = await fetchFn("https://api.x.ai/v1/stt", {
      method: "POST",
      signal: reqSignal.signal,
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (isSignalAborted(signal)) {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: "Provider STT was canceled. Nothing was transcribed." });
    }
    if (!response || typeof response !== "object") {
      return freezeResult({ ok: false, error: "Provider STT could not be reached. Nothing was transcribed." });
    }
    const responseOk = response.ok;
    const responseStatus = response.status;
    if (responseOk !== true) {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: `Provider STT returned ${formatHttpStatus(responseStatus)}. Nothing was transcribed.` });
    }
    const jsonFn = response.json;
    if (typeof jsonFn !== "function") {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: "Provider STT could not be reached. Nothing was transcribed." });
    }
    const payload: unknown = await jsonFn.call(response);
    if (isSignalAborted(signal)) {
      return freezeResult({ ok: false, error: "Provider STT was canceled. Nothing was transcribed." });
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return freezeResult({ ok: false, error: "Provider STT returned no text. Nothing was put in the composer." });
    }
    const rawText = safeReadProp<unknown>(payload, "text");
    const boundedRawText =
      typeof rawText === "string" ? clampWithoutSplitSurrogate(rawText, MAX_RAW_VOICE_TRANSCRIPT_CHARS) : "";
    const cleanedText = boundedRawText ? stripControlChars(boundedRawText).trim() : "";
    const text = cleanedText ? clampWithoutSplitSurrogate(cleanedText, MAX_VOICE_TRANSCRIPT_CHARS) : "";
    if (!text) return freezeResult({ ok: false, error: "Provider STT returned no text. Nothing was put in the composer." });
    return freezeResult({ ok: true, text });
  } catch {
    if (isSignalAborted(signal)) {
      return freezeResult({ ok: false, error: "Provider STT was canceled. Nothing was transcribed." });
    }
    return freezeResult({ ok: false, error: "Provider STT could not be reached. Nothing was transcribed." });
  } finally {
    reqSignal.cleanup();
  }
}
