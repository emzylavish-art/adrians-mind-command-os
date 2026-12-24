/** Server-side helpers for xAI realtime ephemeral client secrets. Docs: POST /v1/realtime/client_secrets with XAI_API_KEY. */

import { stripControlChars } from "./limits.ts";
import { sanitizeAudioFilename } from "./voice-input.ts";

const DEFAULT_REALTIME_MODEL = "grok-voice-latest";
const DEFAULT_EXPIRES_SECONDS = 300;
const MIN_EXPIRES_SECONDS = 10;
const MAX_EXPIRES_SECONDS = 3600;
const DEFAULT_SECRET_TIMEOUT_MS = 15_000;
const DEFAULT_STT_TIMEOUT_MS = 30_000;

export type ClientSecretResult =
  | { ok: true; value: string; expiresAt: number }
  | { ok: false; error: string };

function normalizeExpiresSeconds(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_EXPIRES_SECONDS;
  return Math.min(MAX_EXPIRES_SECONDS, Math.max(MIN_EXPIRES_SECONDS, Math.floor(raw)));
}

function normalizeTimeoutMs(raw: number | undefined, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.floor(raw);
}

function formatHttpStatus(status: number): string {
  return typeof status === "number" && Number.isFinite(status) && status >= 100 && status <= 599
    ? String(Math.floor(status))
    : "an unexpected status";
}

export function realtimeWsUrl(model = DEFAULT_REALTIME_MODEL): string {
  const normalized = typeof model === "string" ? stripControlChars(model).trim() : "";
  return `wss://api.x.ai/v1/realtime?model=${encodeURIComponent(normalized || DEFAULT_REALTIME_MODEL)}`;
}

export function browserWsProtocols(ephemeralValue: string): string[] {
  const normalized = typeof ephemeralValue === "string" ? stripControlChars(ephemeralValue).trim() : "";
  return normalized ? [`xai-client-secret.${normalized}`] : [];
}

export async function mintRealtimeClientSecret(input: {
  apiKey: string | undefined;
  fetch: typeof fetch;
  expiresSeconds?: number;
  timeoutMs?: number;
}): Promise<ClientSecretResult> {
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (!apiKey) {
    return {
      ok: false,
      error: "No XAI_API_KEY is configured on the server. An ephemeral realtime client secret was not minted. Live voice is not connected.",
    };
  }
  try {
    const response = await input.fetch("https://api.x.ai/v1/realtime/client_secrets", {
      method: "POST",
      signal: AbortSignal.timeout(normalizeTimeoutMs(input.timeoutMs, DEFAULT_SECRET_TIMEOUT_MS)),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expires_after: { seconds: normalizeExpiresSeconds(input.expiresSeconds) } }),
    });
    if (!response.ok) {
      return {
        ok: false,
        error: `The realtime client-secret endpoint returned ${formatHttpStatus(response.status)}. Live voice is not connected. Nothing was invented.`,
      };
    }
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, error: "The realtime client-secret response had no value. Live voice is not connected." };
    }
    const record = payload as { value?: unknown; expires_at?: unknown };
    const value = typeof record.value === "string" ? stripControlChars(record.value).trim() : "";
    if (!value) {
      return { ok: false, error: "The realtime client-secret response had no value. Live voice is not connected." };
    }
    const expiresAt =
      typeof record.expires_at === "number" && Number.isFinite(record.expires_at) && record.expires_at > 0
        ? record.expires_at
        : 0;
    return { ok: true, value, expiresAt };
  } catch {
    return { ok: false, error: "The realtime client-secret endpoint could not be reached. Live voice is not connected." };
  }
}

export async function transcribeWithXai(input: {
  apiKey: string | undefined;
  fetch: typeof fetch;
  bytes: ArrayBuffer;
  filename?: string;
  timeoutMs?: number;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (!apiKey) {
    return {
      ok: false,
      error: "No XAI_API_KEY is configured on the server. Provider STT was not called. Use browser speech recognition as a labeled fallback.",
    };
  }
  if (!(input.bytes instanceof ArrayBuffer) || input.bytes.byteLength === 0) {
    return { ok: false, error: "No audio was recorded. Nothing was transcribed." };
  }
  try {
    const form = new FormData();
    form.append("model", "grok-voice-transcribe-2.0");
    const filename = sanitizeAudioFilename(input.filename ?? "note.webm", "audio/webm");
    form.append("file", new Blob([input.bytes]), filename);
    const response = await input.fetch("https://api.x.ai/v1/stt", {
      method: "POST",
      signal: AbortSignal.timeout(normalizeTimeoutMs(input.timeoutMs, DEFAULT_STT_TIMEOUT_MS)),
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (!response.ok) {
      return { ok: false, error: `Provider STT returned ${formatHttpStatus(response.status)}. Nothing was transcribed.` };
    }
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, error: "Provider STT returned no text. Nothing was put in the composer." };
    }
    const record = payload as { text?: unknown };
    const text = typeof record.text === "string" ? stripControlChars(record.text).trim() : "";
    if (!text) return { ok: false, error: "Provider STT returned no text. Nothing was put in the composer." };
    return { ok: true, text };
  } catch {
    return { ok: false, error: "Provider STT could not be reached. Nothing was transcribed." };
  }
}
