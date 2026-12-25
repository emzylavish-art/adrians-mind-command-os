/** Server-side helpers for xAI realtime ephemeral client secrets. Docs: POST /v1/realtime/client_secrets with XAI_API_KEY. */

import { stripControlChars } from "./limits.ts";
import { createRequestSignal } from "./request-signal.ts";
import { MAX_AUDIO_DECODED_BYTES, sanitizeAudioFilename } from "./voice-input.ts";

const DEFAULT_REALTIME_MODEL = "grok-voice-latest";
const DEFAULT_EXPIRES_SECONDS = 300;
const MIN_EXPIRES_SECONDS = 10;
const MAX_EXPIRES_SECONDS = 3600;
const DEFAULT_SECRET_TIMEOUT_MS = 15_000;
const DEFAULT_STT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const INVALID_HEADER_KEY_RE = /[\u0000-\u0020\u007F-\uFFFF]/;
const INVALID_WS_TOKEN_RE = /[\u0000-\u001F\u007F-\uFFFF\s,]/;

export type ClientSecretResult =
  | { ok: true; value: string; expiresAt: number }
  | { ok: false; error: string };

function normalizeApiKey(raw: string | undefined): string {
  if (typeof raw !== "string") return "";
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
    const cancel = response?.body?.cancel;
    if (typeof cancel === "function") {
      void Promise.resolve(cancel.call(response.body)).catch(() => undefined);
    }
  } catch {
    /* ignore */
  }
}

export function realtimeWsUrl(model = DEFAULT_REALTIME_MODEL): string {
  const normalized = typeof model === "string" ? stripControlChars(model).trim() : "";
  return `wss://api.x.ai/v1/realtime?model=${encodeURIComponent(normalized || DEFAULT_REALTIME_MODEL)}`;
}

export function browserWsProtocols(ephemeralValue: string): string[] {
  const normalized = typeof ephemeralValue === "string" ? stripControlChars(ephemeralValue).trim() : "";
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
    return {
      ok: false,
      error: "No XAI_API_KEY is configured on the server. An ephemeral realtime client secret was not minted. Live voice is not connected.",
    };
  }
  if (input.signal?.aborted) {
    return { ok: false, error: "Voice start canceled." };
  }
  const apiKey = normalizeApiKey(input.apiKey);
  if (!apiKey) {
    return {
      ok: false,
      error: "No XAI_API_KEY is configured on the server. An ephemeral realtime client secret was not minted. Live voice is not connected.",
    };
  }
  if (typeof input.fetch !== "function") {
    return { ok: false, error: "The realtime client-secret endpoint could not be reached. Live voice is not connected." };
  }
  const reqSignal = createRequestSignal(
    normalizeTimeoutMs(input.timeoutMs, DEFAULT_SECRET_TIMEOUT_MS),
    input.signal,
  );
  try {
    const response = await input.fetch("https://api.x.ai/v1/realtime/client_secrets", {
      method: "POST",
      signal: reqSignal.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expires_after: { seconds: normalizeExpiresSeconds(input.expiresSeconds) } }),
    });
    if (input.signal?.aborted) {
      safeCancelBody(response);
      return { ok: false, error: "Voice start canceled." };
    }
    if (!response || typeof response !== "object") {
      return { ok: false, error: "The realtime client-secret endpoint could not be reached. Live voice is not connected." };
    }
    if (!response.ok) {
      safeCancelBody(response);
      return {
        ok: false,
        error: `The realtime client-secret endpoint returned ${formatHttpStatus(response.status)}. Live voice is not connected. Nothing was invented.`,
      };
    }
    const payload: unknown = await response.json();
    if (input.signal?.aborted) {
      return { ok: false, error: "Voice start canceled." };
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, error: "The realtime client-secret response had no value. Live voice is not connected." };
    }
    const record = payload as { value?: unknown; expires_at?: unknown };
    const value = typeof record.value === "string" ? stripControlChars(record.value).trim() : "";
    if (!value || INVALID_WS_TOKEN_RE.test(value)) {
      return { ok: false, error: "The realtime client-secret response had no value. Live voice is not connected." };
    }
    const expiresAt =
      typeof record.expires_at === "number" && Number.isFinite(record.expires_at) && record.expires_at > 0
        ? record.expires_at
        : 0;
    return { ok: true, value, expiresAt };
  } catch {
    if (input.signal?.aborted) {
      return { ok: false, error: "Voice start canceled." };
    }
    return { ok: false, error: "The realtime client-secret endpoint could not be reached. Live voice is not connected." };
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
    return {
      ok: false,
      error: "No XAI_API_KEY is configured on the server. Provider STT was not called. Use browser speech recognition as a labeled fallback.",
    };
  }
  if (input.signal?.aborted) {
    return { ok: false, error: "Provider STT was canceled. Nothing was transcribed." };
  }
  const apiKey = normalizeApiKey(input.apiKey);
  if (!apiKey) {
    return {
      ok: false,
      error: "No XAI_API_KEY is configured on the server. Provider STT was not called. Use browser speech recognition as a labeled fallback.",
    };
  }
  if (!(input.bytes instanceof ArrayBuffer) || input.bytes.byteLength === 0) {
    return { ok: false, error: "No audio was recorded. Nothing was transcribed." };
  }
  if (input.bytes.byteLength > MAX_AUDIO_DECODED_BYTES) {
    return { ok: false, error: "Audio recording is too large to transcribe. Nothing was transcribed." };
  }
  if (typeof input.fetch !== "function") {
    return { ok: false, error: "Provider STT could not be reached. Nothing was transcribed." };
  }
  const reqSignal = createRequestSignal(
    normalizeTimeoutMs(input.timeoutMs, DEFAULT_STT_TIMEOUT_MS),
    input.signal,
  );
  try {
    const form = new FormData();
    form.append("model", "grok-voice-transcribe-2.0");
    const filename = sanitizeAudioFilename(input.filename ?? "note.webm", "audio/webm");
    form.append("file", new Blob([input.bytes]), filename);
    const response = await input.fetch("https://api.x.ai/v1/stt", {
      method: "POST",
      signal: reqSignal.signal,
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (input.signal?.aborted) {
      safeCancelBody(response);
      return { ok: false, error: "Provider STT was canceled. Nothing was transcribed." };
    }
    if (!response || typeof response !== "object") {
      return { ok: false, error: "Provider STT could not be reached. Nothing was transcribed." };
    }
    if (!response.ok) {
      safeCancelBody(response);
      return { ok: false, error: `Provider STT returned ${formatHttpStatus(response.status)}. Nothing was transcribed.` };
    }
    const payload: unknown = await response.json();
    if (input.signal?.aborted) {
      return { ok: false, error: "Provider STT was canceled. Nothing was transcribed." };
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, error: "Provider STT returned no text. Nothing was put in the composer." };
    }
    const record = payload as { text?: unknown };
    const text = typeof record.text === "string" ? stripControlChars(record.text).trim() : "";
    if (!text) return { ok: false, error: "Provider STT returned no text. Nothing was put in the composer." };
    return { ok: true, text };
  } catch {
    if (input.signal?.aborted) {
      return { ok: false, error: "Provider STT was canceled. Nothing was transcribed." };
    }
    return { ok: false, error: "Provider STT could not be reached. Nothing was transcribed." };
  } finally {
    reqSignal.cleanup();
  }
}
