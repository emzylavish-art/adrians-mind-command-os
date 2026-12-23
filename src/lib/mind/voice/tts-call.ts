/** Server-side xAI text-to-speech. The API key stays in the Authorization header and is never returned. */

import { resolveXaiVoiceId } from "./voices.ts";

export async function readCappedBytes(res: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    return null;
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes ? null : buf;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function callXaiTts(input: {
  text: string;
  voiceId?: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ ok: true; audio: string; mime: "audio/mpeg" } | { ok: false; error: string; status?: number; retryAfterHeader?: string | null }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const voice_id = resolveXaiVoiceId(input.voiceId);
  const requestSignal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
  let res: Response;
  try {
    res = await fetchImpl("https://api.x.ai/v1/tts", {
      method: "POST",
      redirect: "error",
      signal: requestSignal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${input.apiKey}` },
      body: JSON.stringify({ text: input.text, voice_id, language: "en", output_format: { codec: "mp3" } }),
    });
  } catch {
    return { ok: false, error: "Voice did not answer in time. Nothing was played." };
  }
  if (!res.ok) return { ok: false, status: res.status, retryAfterHeader: res.status === 429 ? res.headers?.get?.("retry-after") ?? null : null, error: `Voice returned ${res.status}. Nothing was played.` };
  let bytes: Buffer | null;
  try {
    bytes = await readCappedBytes(res, 2_000_000);
  } catch (caught) {
    const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
      (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
    if (timedOut) return { ok: false, error: "Voice timed out while reading audio. Nothing was played." };
    // A non-timeout body failure is an answered malformed reply.
    bytes = null;
  }
  if (!bytes || bytes.length < 32) return { ok: false, error: "Voice returned audio that could not be played." };
  return { ok: true, audio: bytes.toString("base64"), mime: "audio/mpeg" };
}


/** Authenticated, self-hosted Qwen3-TTS/Kokoro speech endpoint. The VPS token stays server-side. */
export async function callLocalVpsTts(input: { text: string; baseUrl: string; token: string; fetchImpl?: typeof fetch }): Promise<{ ok: true; audio: string; mime: "audio/wav"; engine: string | null } | { ok: false; error: string; status?: number; retryAfterHeader?: string | null }> {
  if (!input.token || input.token.length < 32) return { ok: false, error: "Local speech service is not configured with an API token." };
  if (!input.text.trim() || input.text.length > 500) return { ok: false, error: "Local speech accepts 1–500 characters." };
  const fetchImpl = input.fetchImpl ?? fetch;
  const base = input.baseUrl.endsWith("/") ? input.baseUrl.slice(0, -1) : input.baseUrl;
  let res: Response;
  try {
    res = await fetchImpl(base + "/speak", { method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000), headers: { "Content-Type": "application/json", Accept: "audio/wav", Authorization: "Bearer " + input.token }, body: JSON.stringify({ text: input.text, format: "wav" }) });
  } catch {
    return { ok: false, error: "Local speech service did not answer in time. Nothing was played." };
  }
  if (!res.ok) return { ok: false, status: res.status, retryAfterHeader: res.status === 429 ? res.headers?.get?.("retry-after") ?? null : null, error: "Local speech service returned " + res.status + ". Nothing was played." };
  const type = (res.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("audio/wav") && !type.includes("audio/x-wav") && !type.includes("application/octet-stream")) return { ok: false, error: "Local speech service returned a non-WAV response." };
  const bytes = await readCappedBytes(res, 4_000_000);
  if (!bytes || bytes.length < 32) return { ok: false, error: "Local speech service returned audio that could not be played." };
  const engine = res.headers.get("x-voice-engine");
  return { ok: true, audio: bytes.toString("base64"), mime: "audio/wav", engine: engine && /^[a-z0-9-]{2,40}$/i.test(engine) ? engine : null };
}
