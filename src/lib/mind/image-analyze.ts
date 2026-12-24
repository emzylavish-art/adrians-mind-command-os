import { parseProviderText } from "./provider-call.ts";
import type { CircuitRegistry } from "./integration-resilience.ts";

export type ImageAnalysis = { ok: boolean; analyzed: boolean; provider: "openai" | null; text: string; error: string };

type FetchLike = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; text: () => Promise<string>; headers?: { get(name: string): string | null }; body?: { getReader: () => ReadableStreamDefaultReader<Uint8Array> } | null }>;
export const IMAGE_ANALYSIS_MODEL = "gpt-4.1-mini";
const MAX_IMAGE_ANALYSIS_RESPONSE_BYTES = 500_000;

async function readBoundedImageReply(response: Awaited<ReturnType<FetchLike>>): Promise<string> {
  const reader = response.body?.getReader();
  const length = Number(response.headers?.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > MAX_IMAGE_ANALYSIS_RESPONSE_BYTES) {
    if (reader) void reader.cancel().catch(() => undefined);
    throw new Error("Vision response exceeded the configured size limit.");
  }
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_IMAGE_ANALYSIS_RESPONSE_BYTES) throw new Error("Vision response exceeded the configured size limit.");
    return text;
  }
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_IMAGE_ANALYSIS_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Vision response exceeded the configured size limit.");
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally { reader.releaseLock(); }
}
export type ImageAnalysisInput = { name: string; bytes: number; imageBase64: string; visionKey: string | undefined };

export function validateImageAnalysis(input: ImageAnalysisInput): { ok: true; mime: string } | (ImageAnalysis & { ok: false }) {
  if (!input.visionKey) {
    return { ok: false, analyzed: false, provider: null, text: "", error: "No vision key is configured. The chat key is not used for images. Nothing was analyzed." };
  }
  if (input.bytes < 32 || !input.imageBase64) {
    return { ok: false, analyzed: false, provider: null, text: "", error: "That image is empty. Nothing was analyzed." };
  }
  if (!/\.(png|jpe?g|gif|webp)$/i.test(input.name)) {
    return { ok: false, analyzed: false, provider: null, text: "", error: "That file is not a supported image. Nothing was analyzed." };
  }
  const bytes = Buffer.from(input.imageBase64, "base64");
  const mime = bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "image/png"
    : bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "image/jpeg"
    : ["GIF89a", "GIF87a"].includes(bytes.subarray(0, 6).toString()) ? "image/gif"
    : bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP" ? "image/webp" : null;
  if (!mime || bytes.length !== input.bytes || bytes.length > 400_000 || bytes.toString("base64") !== input.imageBase64) {
    return { ok: false, analyzed: false, provider: null, text: "", error: "The complete supported image is required. Nothing was analyzed." };
  }
  return { ok: true, mime };
}

export async function analyzeImage(input: ImageAnalysisInput & { fetch: FetchLike; circuits?: CircuitRegistry; circuitKey?: string; signal?: AbortSignal }): Promise<ImageAnalysis> {
  const prepared = validateImageAnalysis(input);
  if (!prepared.ok) return prepared;
  const { mime } = prepared;
  const circuits = input.circuits && input.circuitKey ? input.circuits : null;
  const circuitKey = input.circuitKey ?? "";
  if (circuits) {
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) {
      return {
        ok: false, analyzed: false, provider: "openai", text: "",
        error: "Vision is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".",
      };
    }
  }
  const requestSignal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await input.fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${input.visionKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: IMAGE_ANALYSIS_MODEL,
        messages: [{ role: "user", content: [{ type: "text", text: "Describe this image." }, { type: "image_url", image_url: { url: `data:${mime};base64,${input.imageBase64}` } }] }],
      }),
      signal: requestSignal,
    });
  } catch {
    circuits?.failure(circuitKey, { status: null });
    return { ok: false, analyzed: false, provider: "openai", text: "", error: "The vision provider could not be reached. Nothing was invented." };
  }
  if (!response.ok) {
    if (response.status === 429 || response.status >= 500 || response.status === 408) circuits?.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
    // A non-retryable refusal still means the endpoint answered: release any trial lease.
    else circuits?.success(circuitKey);
    return { ok: false, analyzed: false, provider: "openai", text: "", error: `Vision returned ${response.status}. Nothing was invented.` };
  }
  let raw = "";
  try {
    raw = await readBoundedImageReply(response);
  } catch (caught) {
    const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
      (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
    if (timedOut) {
      // Our own deadline aborted the body read: an upstream timeout.
      circuits?.failure(circuitKey, { status: null });
      return { ok: false, analyzed: false, provider: "openai", text: "", error: "The vision request timed out. Nothing was invented." };
    }
    // The status line arrived: a broken/oversized body read is a shape defect, not an outage.
    circuits?.success(circuitKey);
    return { ok: false, analyzed: false, provider: "openai", text: "", error: caught instanceof Error && caught.message.includes("exceeded the configured size")
      ? "Vision returned an oversized reply. Nothing was invented."
      : "Vision returned an unreadable reply. Nothing was invented." };
  }
  const text = parseProviderText("openai", raw).slice(0, 2000);
  if (!text.trim()) {
    // The provider answered 2xx; an empty reply is not an outage.
    circuits?.success(circuitKey);
    return { ok: false, analyzed: false, provider: "openai", text: "", error: "Vision returned an empty reply. Nothing was invented." };
  }
  circuits?.success(circuitKey);
  return { ok: true, analyzed: true, provider: "openai", text, error: "" };
}
