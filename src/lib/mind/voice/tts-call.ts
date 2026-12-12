/** Server-side xAI text-to-speech. The API key stays in the Authorization header and is never returned. */

import { resolveXaiVoiceId } from "./voices.ts";

export async function callXaiTts(input: {
  text: string;
  voiceId?: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; audio: string; mime: "audio/mpeg" } | { ok: false; error: string; status?: number }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const voice_id = resolveXaiVoiceId(input.voiceId);
  let res: Response;
  try {
    res = await fetchImpl("https://api.x.ai/v1/tts", {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${input.apiKey}` },
      body: JSON.stringify({ text: input.text, voice_id, language: "en", output_format: { codec: "mp3" } }),
    });
  } catch {
    return { ok: false, error: "Voice did not answer in time. Nothing was played." };
  }
  if (!res.ok) return { ok: false, status: res.status, error: `Voice returned ${res.status}. Nothing was played.` };
  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > 2_000_000) return { ok: false, error: "Voice returned audio that could not be played." };
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length < 32 || bytes.length > 2_000_000) return { ok: false, error: "Voice returned audio that could not be played." };
  return { ok: true, audio: bytes.toString("base64"), mime: "audio/mpeg" };
}


/** Authenticated, self-hosted Qwen3-TTS/Kokoro speech endpoint. The VPS token stays server-side. */
export async function callLocalVpsTts(input: { text: string; baseUrl: string; token: string; fetchImpl?: typeof fetch }): Promise<{ ok: true; audio: string; mime: "audio/wav"; engine: string | null } | { ok: false; error: string; status?: number }> {
  if (!input.token || input.token.length < 32) return { ok: false, error: "Local speech service is not configured with an API token." };
  if (!input.text.trim() || input.text.length > 500) return { ok: false, error: "Local speech accepts 1–500 characters." };
  const fetchImpl = input.fetchImpl ?? fetch;
  const base = input.baseUrl.endsWith("/") ? input.baseUrl.slice(0, -1) : input.baseUrl;
  let res: Response;
  try {
    res = await fetchImpl(base + "/speak", { method: "POST", signal: AbortSignal.timeout(60_000), headers: { "Content-Type": "application/json", Accept: "audio/wav", Authorization: "Bearer " + input.token }, body: JSON.stringify({ text: input.text, format: "wav" }) });
  } catch {
    return { ok: false, error: "Local speech service did not answer in time. Nothing was played." };
  }
  if (!res.ok) return { ok: false, status: res.status, error: "Local speech service returned " + res.status + ". Nothing was played." };
  const type = (res.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("audio/wav") && !type.includes("audio/x-wav") && !type.includes("application/octet-stream")) return { ok: false, error: "Local speech service returned a non-WAV response." };
  const length = Number(res.headers.get("content-length") || 0);
  if (length > 4_000_000) return { ok: false, error: "Local speech response is too large." };
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length < 32 || bytes.length > 4_000_000) return { ok: false, error: "Local speech service returned audio that could not be played." };
  const engine = res.headers.get("x-voice-engine");
  return { ok: true, audio: bytes.toString("base64"), mime: "audio/wav", engine: engine && /^[a-z0-9-]{2,40}$/i.test(engine) ? engine : null };
}
