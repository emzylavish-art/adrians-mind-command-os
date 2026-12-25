/** Server-side xAI speech-to-text (POST /v1/stt). Never log the API key. */

import { stripControlChars } from "./limits.ts";
import { createRequestSignal } from "./request-signal.ts";
import { audioMimeBase, isAllowedAudioMime, sanitizeAudioFilename } from "./voice-input.ts";

export const STT_URL = "https://api.x.ai/v1/stt";
export const STT_MODEL = "grok-voice-transcribe-2.0";
const DEFAULT_STT_TIMEOUT_MS = 30_000;
const MAX_STT_TIMEOUT_MS = 120_000;
const HEADER_CONTROL_RE = /[\u0000-\u001F\u007F]/;

export type SttResult =
  | { ok: true; text: string; duration: number | null }
  | { ok: false; error: string };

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

export async function transcribeWavBytes(input: {
  bytes: Uint8Array;
  apiKey: string;
  filename?: string;
  mime?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<SttResult> {
  if (input.signal?.aborted) {
    return { ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." };
  }
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (!apiKey || HEADER_CONTROL_RE.test(apiKey)) {
    return { ok: false, error: "No speech key is configured. Nothing was transcribed." };
  }
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength === 0) {
    return { ok: false, error: "No audio was recorded. Nothing was transcribed." };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const form = new FormData();
  const rawMime = typeof input.mime === "string" && input.mime ? input.mime : "audio/wav";
  const mime = isAllowedAudioMime(rawMime) ? audioMimeBase(rawMime) : "audio/wav";
  const filename = sanitizeAudioFilename(input.filename, mime);
  // Uint8Array → ArrayBuffer copy so BlobPart typing is happy across runtimes.
  const copy = new Uint8Array(input.bytes);
  form.append("file", new Blob([copy], { type: mime }), filename);
  form.append("model", STT_MODEL);
  const reqSignal = createRequestSignal(normalizeTimeoutMs(input.timeoutMs), input.signal);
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
      if (input.signal?.aborted) {
        return { ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." };
      }
      return { ok: false, error: "Speech-to-text did not answer in time. Nothing was transcribed." };
    }
    if (input.signal?.aborted) {
      void response.body?.cancel?.().catch(() => undefined);
      return { ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." };
    }
    if (!response.ok) {
      void response.body?.cancel?.().catch(() => undefined);
      return { ok: false, error: `Speech-to-text returned ${formatHttpStatus(response.status)}. Nothing was transcribed.` };
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      if (input.signal?.aborted) {
        void response.body?.cancel?.().catch(() => undefined);
        return { ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." };
      }
      return { ok: false, error: "Speech-to-text returned a response that could not be read." };
    }
    if (input.signal?.aborted) {
      return { ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." };
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, error: "Speech-to-text returned a response that could not be read." };
    }
    const record = payload as { text?: unknown; duration?: unknown };
    const text = typeof record.text === "string" ? stripControlChars(record.text).trim() : "";
    if (!text) return { ok: false, error: "No words were recognized. Nothing was inserted." };
    const duration =
      typeof record.duration === "number" && Number.isFinite(record.duration) && record.duration >= 0
        ? record.duration
        : null;
    return { ok: true, text, duration };
  } finally {
    reqSignal.cleanup();
  }
}
