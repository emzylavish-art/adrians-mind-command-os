/** Server-side xAI speech-to-text (POST /v1/stt). Never log the API key. */

import { audioMimeBase, isAllowedAudioMime, sanitizeAudioFilename } from "./voice-input.ts";
import { readCappedBody } from "../mcp/http-body.ts";

export const STT_URL = "https://api.x.ai/v1/stt";
export const STT_MODEL = "grok-voice-transcribe-2.0";

export type SttResult =
  | { ok: true; text: string; duration: number | null }
  | { ok: false; error: string; code?: "provider_not_configured" | "empty_transcript" | "provider_rejected" | "rate_limited" | "network_failure"; status?: number; retryAfterHeader?: string | null };

export async function transcribeWavBytes(input: {
  bytes: Uint8Array;
  apiKey: string;
  filename?: string;
  language?: string;
  mime?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<SttResult> {
  if (!input.apiKey) return { ok: false, code: "provider_not_configured", error: "No speech key is configured. Nothing was transcribed." };
  if (!input.bytes.length) return { ok: false, code: "empty_transcript", error: "No audio was recorded. Nothing was transcribed." };
  const fetchImpl = input.fetchImpl ?? fetch;
  const form = new FormData();
  const rawMime = input.mime || "audio/wav";
  const mime = isAllowedAudioMime(rawMime) ? audioMimeBase(rawMime) : "audio/wav";
  const filename = sanitizeAudioFilename(input.filename, mime);
  // Uint8Array → ArrayBuffer copy so BlobPart typing is happy across runtimes.
  const copy = new Uint8Array(input.bytes);
  form.append("file", new Blob([copy], { type: mime }), filename);
  form.append("model", STT_MODEL);
  if (input.language) form.append("language", input.language);
  const requestSignal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs ?? 30_000)]) : AbortSignal.timeout(input.timeoutMs ?? 30_000);
  let response: Response;
  try {
    response = await fetchImpl(STT_URL, {
      method: "POST",
      redirect: "error",
      signal: requestSignal,
      headers: { Authorization: `Bearer ${input.apiKey}` },
      body: form,
    });
  } catch {
    return { ok: false, code: "network_failure", error: "Speech-to-text did not answer in time. Nothing was transcribed." };
  }
  if (!response.ok) {
    return { ok: false, status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get?.("retry-after") ?? null : null, code: response.status === 429 ? "rate_limited" : response.status === 401 || response.status === 403 ? "provider_rejected" : response.status === 408 || response.status >= 500 ? "network_failure" : "provider_rejected", error: `Speech-to-text returned ${response.status}. Nothing was transcribed.` };
  }
  let payload: { text?: string; duration?: number };
  try {
    const capped = await readCappedBody(response, 256_000, { signal: requestSignal });
    if (!capped.ok) return { ok: false, code: "provider_rejected", error: "Speech-to-text returned a response that was too large." };
    payload = JSON.parse(capped.text) as { text?: string; duration?: number };
  } catch (caught) {
    const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
      (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
    if (timedOut) {
      return { ok: false, code: "network_failure", error: "Speech-to-text timed out while reading the transcript. Nothing was transcribed." };
    }
    // Other unreadable 2xx bodies are answered malformed replies, not outages.
    return { ok: false, code: "provider_rejected", error: "Speech-to-text returned a response that could not be read." };
  }
  const text = (payload.text || "").trim();
  if (!text) return { ok: false, code: "empty_transcript", error: "No words were recognized. Nothing was inserted." };
  return { ok: true, text, duration: typeof payload.duration === "number" ? payload.duration : null };
}
