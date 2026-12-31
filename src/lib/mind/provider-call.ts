import { isLocalConsultRunner } from "./model-consult.ts";
import { consumeProviderStream } from "./ai-provider-stream.ts";
import { consumeOllamaStream, mergeProviderReceipt } from "./provider-call-stream.ts";
/** Bounded provider-specific chat calls with normalised assistant text. */
import { reportedModel, type ModelUsage } from "./stream.ts";
import { isOpenRouterFreeModel, NEMOTRON_FREE_MODEL, OPENROUTER_FREE_MODEL_REQUIRED, OPENROUTER_FREE_ROUTING } from "./provider-catalog.ts";
import { normalizeProviderReceipt as executionReceipt } from "./provider-receipt.ts";
import { parseModelControls, type ModelControls } from "./model-tiers.ts";
import { readProviderReceipt, type ProviderReceipt as UsageReceipt } from "./provider-usage.ts";
import { circuitDecision, adaptiveBackoffMs, type CircuitRegistry } from "./integration-resilience.ts";

export type ProviderName = "grok" | "openai" | "anthropic" | "gemini" | "openrouter";

export type ProviderReceipt = {
  usage?: ModelUsage | null;
  executionLocation?: "local" | "hosted";
  requestId?: string | null;
  finishReason?: string | null;
};

/** Missing or invalid counters remain unknown; zero is retained only when reported. */
export function normalizeProviderReceipt(id: string, payload: Record<string, any>, headers?: Pick<Headers, "get">): ProviderReceipt {
  const source = id === "gemini" ? payload.usageMetadata : id === "ollama" ? payload : payload.usage;
  const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const prompt_tokens = count(id === "gemini" ? source?.promptTokenCount : id === "anthropic" ? source?.input_tokens : id === "ollama" ? source?.prompt_eval_count : source?.prompt_tokens);
  const completion_tokens = count(id === "gemini" ? source?.candidatesTokenCount : id === "anthropic" ? source?.output_tokens : id === "ollama" ? source?.eval_count : source?.completion_tokens);
  const label = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null;
  return {
    executionLocation: executionReceipt(id, payload, headers).executionLocation,
    usage: prompt_tokens === undefined && completion_tokens === undefined ? null : { ...(prompt_tokens !== undefined ? { prompt_tokens } : {}), ...(completion_tokens !== undefined ? { completion_tokens } : {}) },
    requestId: label(headers?.get("x-request-id")) ?? label(headers?.get("request-id")) ?? label(payload.id) ?? label(payload.responseId),
    finishReason: label(id === "gemini" ? payload.candidates?.[0]?.finishReason : id === "anthropic" ? payload.stop_reason : id === "ollama" ? payload.done_reason : payload.choices?.[0]?.finish_reason),
  };
}
type OtherProvider = Exclude<ProviderName, "grok">;
type History = { role: "user" | "assistant"; content: string };
export type ProviderCallResult = { dispatched?: boolean; ok: boolean; text: string; error: string; model?: string; httpStatus?: number; retryAfter?: string; delivery?: "streamed" | "buffered"; retryAfterMs?: number; circuitOpen?: boolean } & Partial<ProviderReceipt & UsageReceipt>;
const KEYS: Record<OtherProvider, string> = {
  openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY", openrouter: "OPENROUTER_API_KEY",
};
const MODELS: Record<OtherProvider, string> = {
  openai: "gpt-4.1-mini", anthropic: "claude-sonnet-4-5",
  gemini: "gemini-3.1-flash-lite", openrouter: "",
};
export function configuredProviders(env: Record<string, string | undefined>): Record<OtherProvider, boolean> {
  return {
    openai: Boolean(env.OPENAI_API_KEY?.trim()), anthropic: Boolean(env.ANTHROPIC_API_KEY?.trim()),
    gemini: Boolean(env.GEMINI_API_KEY?.trim()), openrouter: Boolean(env.OPENROUTER_API_KEY?.trim()),
  };
}
export function selectProvider(id: unknown, env: Record<string, string | undefined>):
  { ok: true; id: ProviderName; model: string } | { ok: false; error: string } {
  const name = id == null || id === "" ? "grok" : id;
  if (name === "grok") return { ok: true, id: "grok", model: "grok-4.5" };
  if (name !== "openai" && name !== "anthropic" && name !== "gemini" && name !== "openrouter") {
    return { ok: false, error: "That provider is not known. Another provider is not substituted." };
  }
  if (!env[KEYS[name]]?.trim()) return { ok: false, error: "No " + name + " key is configured. Another provider is not substituted." };
  const model = name === "openrouter" ? env.OPENROUTER_MODEL?.trim() || NEMOTRON_FREE_MODEL : MODELS[name];
  if (name === "openrouter" && !isOpenRouterFreeModel(model)) return { ok: false, error: OPENROUTER_FREE_MODEL_REQUIRED };
  return { ok: true, id: name, model };
}
type FetchLike = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; headers?: Pick<Headers, "get">; body?: ReadableStream<Uint8Array> | null; text: () => Promise<string> }>;
const MAX_PROVIDER_RESPONSE_BYTES = 500_000;

async function readBoundedProviderText(response: Awaited<ReturnType<FetchLike>>): Promise<string> {
  const reader = response.body?.getReader();
  const length = Number(response.headers?.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > MAX_PROVIDER_RESPONSE_BYTES) {
    if (reader) void reader.cancel().catch(() => undefined);
    throw new Error("Provider response exceeded the supported byte limit.");
  }
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_PROVIDER_RESPONSE_BYTES) throw new Error("Provider response exceeded the supported byte limit.");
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
      if (bytes > MAX_PROVIDER_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Provider response exceeded the supported byte limit.");
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally { reader.releaseLock(); }
}

/**
 * Optional per-call circuit/backoff controls. When omitted, provider calls keep
 * their original single-attempt, "nothing was substituted" behaviour. Callers
 * that opt in supply a registry and observe `circuit` on the result before an
 * explicit retry; no retry is ever scheduled automatically.
 */
export type ProviderCircuitOptions = {
  /** Caller-owned circuit registry (tests inject an isolated instance). */
  circuits?: CircuitRegistry;
  /** Namespace for the circuit key (e.g. "owner:<id>:openai"). Defaults to the provider id. */
  circuitKey?: string;
  /** Base delay used for the suggested explicit-retry backoff. */
  backoffBaseMs?: number;
  /** Cap for the suggested explicit-retry backoff. */
  backoffMaxMs?: number;
  now?: () => number;
  rng?: () => number;
};
function readableBlocks(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((part) => {
    if (!part || typeof part !== "object") return "";
    const p = part as { type?: unknown; text?: unknown };
    return typeof p.text === "string" && (p.type === "text" || p.type === "output_text" || p.type == null) ? p.text : "";
  }).join("");
}
/** Extract assistant content only: never put upstream JSON into chat history. */
export function parseProviderText(id: OtherProvider, raw: string): string {
  if (raw.length > 500_000) return "";
  let json: any;
  try { json = JSON.parse(raw); } catch { return ""; }
  if (!json || typeof json !== "object") return "";
  return extractAssistantText(id, json);
}

function extractAssistantText(id: OtherProvider, json: Record<string, any>): string {
  let text = "";
  if (id === "openai" || id === "openrouter") {
    text = readableBlocks(json.choices?.[0]?.message?.content);
  } else if (id === "anthropic") {
    text = readableBlocks(json.content);
  } else if (id === "gemini") {
    const parts = json.candidates?.[0]?.content?.parts;
    text = Array.isArray(parts) ? parts.filter((p: { thought?: unknown }) => p?.thought !== true).map((p: { text?: unknown }) => typeof p?.text === "string" ? p.text : "").join("") : "";
  }
  return text.trim();
}
/**
 * Turn a Retry-After header into a bounded suggested delay for an explicit
 * retry. Falls back to jittered backoff when the header is absent or unusable.
 * The value is guidance only; this module never waits or retries on its own.
 */
function retryAfterMsFor(
  header: string | undefined,
  options: { now?: () => number; baseMs?: number; maxMs?: number; rng?: () => number } = {},
): number {
  const nowMs = options.now ? options.now() : Date.now();
  const maxMs = options.maxMs ?? 60_000;
  if (header) {
    const seconds = /^\d+(?:\.\d+)?$/.test(header.trim()) ? Number(header.trim()) : NaN;
    if (Number.isFinite(seconds)) return Math.min(maxMs, Math.max(0, Math.round(seconds * 1000)));
    const when = Date.parse(header);
    if (Number.isFinite(when)) return Math.min(maxMs, Math.max(0, when - nowMs));
  }
  return adaptiveBackoffMs({ attempt: 1, baseMs: options.baseMs, maxMs, rng: options.rng });
}

export async function callConfiguredProvider(input: {
  id: OtherProvider;
  key: string;
  prompt: string;
  model?: string;
  systemPrompt?: string;
  history?: History[];
  controls?: ModelControls;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  onDispatch?: () => void;
  fetch: FetchLike;
  /** Optional circuit/backoff controls (see ProviderCircuitOptions). */
  circuits?: CircuitRegistry;
  /** Namespace for the circuit key (e.g. "owner:<id>:openai"). Defaults to the provider id. */
  circuitKey?: string;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  now?: () => number;
  rng?: () => number;
}): Promise<ProviderCallResult> {
  if (!input.key) return { dispatched: false, ok: false, text: "", error: "No " + input.id + " key is configured. Nothing was sent." };
  const prompt = input.prompt.trim();
  if (!prompt) return { dispatched: false, ok: false, text: "", error: "Write a message first." };
  const controls = parseModelControls(input.controls);
  if (!controls.ok) return { dispatched: false, ok: false, text: "", error: controls.error, httpStatus: 400 };
  const answerTokens = controls.controls.answerTokens;
  const history = (input.history ?? [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string");
  const systemPrompt = input.systemPrompt?.trim();
  const messages = [...history, { role: "user" as const, content: prompt }];
  const completionMessages = [
    ...(systemPrompt ? [{ role: "system" as const, content: systemPrompt }] : []),
    ...messages,
  ];
  const models = { ...MODELS, [input.id]: input.model || MODELS[input.id] };
  if (input.id === "openrouter" && !isOpenRouterFreeModel(models.openrouter)) {
    return { dispatched: false, ok: false, text: "", error: OPENROUTER_FREE_MODEL_REQUIRED, httpStatus: 400 };
  }
  const endpoints: Record<OtherProvider, { url: string; init: RequestInit }> = {
    openai: {
      url: "https://api.openai.com/v1/chat/completions",
      init: { headers: { authorization: "Bearer " + input.key, "content-type": "application/json" },
        body: JSON.stringify({ model: models.openai, messages: completionMessages, ...(answerTokens !== undefined ? { max_tokens: answerTokens } : {}) }) },
    },
    anthropic: {
      url: "https://api.anthropic.com/v1/messages",
      init: { headers: { "x-api-key": input.key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: models.anthropic, max_tokens: answerTokens ?? 400, ...(systemPrompt ? { system: systemPrompt } : {}), messages }) },
    },
    gemini: {
      url: "https://generativelanguage.googleapis.com/v1beta/models/" + models.gemini + ":generateContent",
      init: { headers: { "content-type": "application/json", "x-goog-api-key": input.key }, body: JSON.stringify({
        ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
        contents: messages.map((message) => ({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }] })),
        ...(answerTokens !== undefined ? { generationConfig: { maxOutputTokens: answerTokens } } : {}),
      }) },
    },
    openrouter: {
      url: "https://openrouter.ai/api/v1/chat/completions",
      init: { headers: { authorization: "Bearer " + input.key, "content-type": "application/json" },
        body: JSON.stringify({ model: models.openrouter, messages: completionMessages, provider: OPENROUTER_FREE_ROUTING, ...(answerTokens !== undefined ? { max_tokens: answerTokens } : {}) }) },
    },
  };
  const target = endpoints[input.id];
  if (input.onDelta) {
    if (input.id === "gemini") target.url = target.url.replace(":generateContent", ":streamGenerateContent?alt=sse");
    else target.init.body = JSON.stringify({ ...JSON.parse(String(target.init.body)), stream: true, ...(["openai", "openrouter"].includes(input.id) ? { stream_options: { include_usage: true } } : {}) });
  }
  if (input.signal?.aborted) return { dispatched: false, ok: false, text: "", error: "Canceled before dispatch." };
  const circuits = input.circuits;
  const circuitKey = input.circuitKey ?? input.id;
  if (circuits) {
    const decision = circuitDecision(circuits.snapshot(circuitKey), circuitKey, { now: input.now, rng: input.rng });
    if (!decision.allowed) {
      return {
        dispatched: false, ok: false, text: "", circuitOpen: true, httpStatus: 429,
        error: input.id + " is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + decision.retryAt + ".",
      };
    }
    circuits.admit(circuitKey);
  }
  // A local dispatch callback runs before any request leaves this process: a
  // throw here is not an upstream outage and must never report a dispatch.
  try { input.onDispatch?.(); }
  catch {
    circuits?.success(circuitKey);
    return { dispatched: false, ok: false, text: "", error: input.id + " dispatch could not be recorded locally. Nothing was sent." };
  }
  let response: Awaited<ReturnType<FetchLike>>;
  const requestSignal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000);
  try {
    response = await input.fetch(target.url, { method: "POST", redirect: "error", ...target.init, signal: requestSignal });
  } catch (caught) {
    // The caller's own stop is not an outage; a timeout or failed transport is.
    if (input.signal?.aborted && !(caught instanceof Error && caught.name === "TimeoutError")) circuits?.success(circuitKey);
    else if (circuits) circuits.failure(circuitKey, { status: null });
    const backoff = adaptiveBackoffMs({ attempt: 1, baseMs: input.backoffBaseMs, maxMs: input.backoffMaxMs, rng: input.rng });
    return { ok: false, text: "", dispatched: true, retryAfterMs: backoff, error: input.id + " could not be reached. Nothing was substituted." };
  }
  if (circuits && !response.ok) {
    // Non-retryable 4xx never trips the breaker; successful responses settle
    // only after their body has been consumed.
    circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.headers?.get("retry-after") ?? null });
  }
  let errorModel: string | undefined;
  let errorMetadata: unknown = null;
  if (!response.ok) {
    try {
      const raw = await readBoundedProviderText(response);
      if (raw.length <= MAX_PROVIDER_RESPONSE_BYTES) {
        const payload = JSON.parse(raw);
        errorMetadata = payload;
        const label = input.id === "gemini" ? payload?.modelVersion : payload?.model;
        if (typeof label === "string" && label.length <= 300 && !/\p{Cc}/u.test(label)) errorModel = label;
      }
    } catch { /* Status and response headers remain usable without a JSON body. */ }
  }
  let responseReceipt = readProviderReceipt(input.id, errorMetadata, response.headers);
  if (response.status === 429) {
    const rawDelay = response.headers?.get("retry-after")?.trim();
    const retryAfter = rawDelay && (/^\d{1,8}$/.test(rawDelay) || (rawDelay.length <= 40 && Number.isFinite(Date.parse(rawDelay)))) ? rawDelay : undefined;
    const retryAfterMs = retryAfterMsFor(retryAfter, { now: input.now, baseMs: input.backoffBaseMs, maxMs: input.backoffMaxMs, rng: input.rng });
    return { dispatched: true, executionLocation: "hosted", ok: false, text: "", model: errorModel, ...responseReceipt, httpStatus: 429, retryAfter, retryAfterMs, error: input.id + " rate limited the request. Nothing was substituted." };
  }
  if (response.status === 401 || response.status === 403) return { dispatched: true, executionLocation: "hosted", ok: false, text: "", model: errorModel, ...responseReceipt, httpStatus: response.status, error: input.id + " rejected the API key or account permissions." };
  if (!response.ok) return { dispatched: true, executionLocation: "hosted", ok: false, text: "", model: errorModel, ...responseReceipt, httpStatus: response.status >= 400 && response.status <= 599 ? response.status : undefined, error: input.id + " returned HTTP " + response.status + ". Nothing was substituted." };
  if (input.onDelta && response.body && response.headers?.get("content-type")?.toLowerCase().includes("text/event-stream")) {
    const kind = input.id === "anthropic" || input.id === "gemini" ? input.id : "openai";
    const parsed = await consumeProviderStream(kind, { getReader: () => response.body!.getReader() }, input.onDelta, event => {
      const payload = input.id === "anthropic" && event.type === "message_start" ? event.message : event;
      responseReceipt = mergeProviderReceipt(responseReceipt, readProviderReceipt(input.id, payload, response.headers));
    }, requestSignal);
    if (circuits) {
      const timedOut = (!parsed.ok && parsed.timedOut === true) || (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
      if (timedOut) circuits.failure(circuitKey, { status: null });
      else circuits.success(circuitKey);
    }
    return parsed.ok ? { dispatched: true, executionLocation: "hosted", ok: true, text: parsed.text, ...responseReceipt, usage: parsed.usage ?? responseReceipt.usage, model: parsed.model, delivery: "streamed", error: "" }
      : { dispatched: true, executionLocation: "hosted", ok: false, text: "", model: errorModel, ...responseReceipt, delivery: "streamed", error: parsed.error };
  }
  let raw: string;
  try {
    raw = await readBoundedProviderText(response);
  } catch (caught) {
    if (circuits) {
      if (caught instanceof Error && caught.name === "TimeoutError") circuits.failure(circuitKey, { status: null });
      else circuits.success(circuitKey);
    }
    const oversized = caught instanceof Error && caught.message.includes("exceeded the supported byte limit");
    return { dispatched: true, executionLocation: "hosted", ok: false, text: "", model: errorModel, ...responseReceipt, error: oversized
      ? input.id + " returned a response larger than the supported limit."
      : input.id + " returned an unreadable response." };
  }
  circuits?.success(circuitKey);
  try {
    const payload = JSON.parse(raw);
    const parsed = payload && typeof payload === "object" ? extractAssistantText(input.id, payload) : "";
    const receipt = readProviderReceipt(input.id, payload, response.headers);
    if (parsed) input.onDelta?.(parsed);
    return parsed ? { dispatched: true, executionLocation: "hosted", ok: true, text: parsed, ...receipt, ...(input.onDelta ? { delivery: "buffered" as const } : {}), model: reportedModel(input.id === "gemini" ? payload.modelVersion : payload.model), error: "" } :
      { dispatched: true, executionLocation: "hosted", ok: false, text: "", ...receipt, error: input.id + " returned no assistant text or an unsupported response format." };
  } catch {
    return { dispatched: true, executionLocation: "hosted", ok: false, text: "", model: errorModel, ...responseReceipt, error: input.id + " returned an unreadable response." };
  }
}
export function httpStatusForProviderSelection(error: string): 400 | 503 {
  if (/not known/i.test(error)) return 400;
  if (/not configured|No .+ key is configured/i.test(error)) return 503;
  return 400;
}

export const NEMOTRON_MODEL = NEMOTRON_FREE_MODEL;

/** Sends the selected model to its own runner. Never substitutes Grok. */
export async function routeSelectedModel(input: {
  id: string;
  prompt: string;
  env: Record<string, string | undefined>;
  systemPrompt?: string;
  history?: History[];
  controls?: ModelControls;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  onDispatch?: () => void;
  fetch: FetchLike;
  circuits?: CircuitRegistry;
  circuitKey?: string;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  now?: () => number;
  rng?: () => number;
}): Promise<ProviderCallResult & { model: string; requestedModel?: string }> {
  const prompt = input.prompt.trim();
  if (!prompt) return { dispatched: false, ok: false, text: "", error: "Write a message first. Nothing was sent.", model: input.id };
  const controls = parseModelControls(input.controls);
  if (!controls.ok) return { dispatched: false, ok: false, text: "", error: controls.error, model: input.id, httpStatus: 400 };
  if (input.id === "nemotron" || input.id === "openrouter") {
    const key = input.env.OPENROUTER_API_KEY;
    if (!key) return { dispatched: false, ok: false, text: "", error: "OpenRouter is selected, but no OpenRouter key is connected. Nothing was sent and Grok was not substituted.", model: input.id };
    const model = input.id === "nemotron" ? NEMOTRON_MODEL : input.env.OPENROUTER_MODEL?.trim() || NEMOTRON_FREE_MODEL;
    const called = await callConfiguredProvider({
      id: "openrouter",
      key,
      prompt,
      systemPrompt: input.systemPrompt,
      history: input.history,
      controls: controls.controls,
      signal: input.signal,
      onDelta: input.onDelta,
      model,
      fetch: input.fetch, onDispatch: input.onDispatch,
      circuits: input.circuits, circuitKey: input.circuitKey, backoffBaseMs: input.backoffBaseMs, backoffMaxMs: input.backoffMaxMs,
      now: input.now, rng: input.rng,
    });
    return { ...called, model: reportedModel(called.model), requestedModel: model };
  }
  if (input.id === "ollama") {
    const url = input.env.LOCAL_MODEL_URL;
    if (!url) return { dispatched: false, ok: false, text: "", error: "Local model is selected, but no local runner is reachable. Nothing was sent and Grok was not substituted.", model: "ollama" };
    const route = { requestedModel: input.env.OLLAMA_MODEL || "local", executionLocation: isLocalConsultRunner(url) ? "local" as const : "hosted" as const };
    let nativeOllama = false;
    try { nativeOllama = new URL(url).pathname.replace(/\/$/, "") === "/api/generate"; } catch { /* The existing runner connection reports invalid URL errors without dispatch fallback. */ }
    if (controls.controls.answerTokens !== undefined && !nativeOllama) return { dispatched: false, ok: false, text: "", error: "The configured local runner does not declare the native Ollama answer-budget contract. Choose the provider default or configure its /api/generate endpoint. Nothing was sent.", model: "model unknown", httpStatus: 400 };
    if (input.signal?.aborted) return { dispatched: false, ok: false, text: "", error: "Canceled before dispatch.", model: "model unknown" };
    const circuits = input.circuits;
    const circuitKey = input.circuitKey ?? input.id;
    if (circuits) {
      const decision = circuitDecision(circuits.snapshot(circuitKey), circuitKey, { now: input.now, rng: input.rng });
      if (!decision.allowed) {
        return { ...route, dispatched: false, ok: false, text: "", circuitOpen: true, httpStatus: 429, model: "model unknown",
          error: "ollama is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + decision.retryAt + "." };
      }
      circuits.admit(circuitKey);
    }
    // A local dispatch callback runs before any request leaves this process: a
    // throw here is not an upstream outage and must never report a dispatch.
    try { input.onDispatch?.(); }
    catch {
      circuits?.success(circuitKey);
      return { ...route, dispatched: false, ok: false, text: "", error: "The local model dispatch could not be recorded. Nothing was sent.", model: "model unknown" };
    }
    let response: Awaited<ReturnType<FetchLike>>;
    const requestSignal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000);
    try {
      response = await input.fetch(url, { method: "POST", redirect: "error", signal: requestSignal, headers: { "content-type": "application/json" }, body: JSON.stringify({ model: input.env.OLLAMA_MODEL || "local", prompt, ...(input.systemPrompt ? { system: input.systemPrompt } : {}), ...(nativeOllama ? { stream: Boolean(input.onDelta), ...(controls.controls.answerTokens === undefined ? {} : { options: { num_predict: controls.controls.answerTokens } }) } : {}) }) });
    } catch (caught) {
      // A caller stop is not an outage; a timeout or failed transport is.
      if (input.signal?.aborted && !(caught instanceof Error && caught.name === "TimeoutError")) circuits?.success(circuitKey);
      else if (circuits) circuits.failure(circuitKey, { status: null });
      return { ...route, dispatched: true, ok: false, text: "", error: "Local model runner could not be reached. Nothing was substituted.", model: "model unknown" };
    }
    if (circuits && !response.ok) {
      // Non-retryable 4xx never trips the breaker; 2xx settles after body read.
      circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
    }
    const responseReceipt = readProviderReceipt("ollama", null, response.headers);
    if (!response.ok) {
      let payload: Record<string, unknown> | null = null;
      try {
        const raw = await readBoundedProviderText(response);
        if (raw.length <= 500_000) payload = JSON.parse(raw);
      } catch { /* The HTTP status remains available without a JSON receipt. */ }
      return { ...route, dispatched: true, ok: false, text: "", httpStatus: response.status >= 400 && response.status <= 599 ? response.status : undefined, ...readProviderReceipt("ollama", payload, response.headers),
        error: "Local model runner returned HTTP " + response.status + ". Nothing was substituted.", model: reportedModel(payload?.model) };
    }
    if (nativeOllama && input.onDelta && response.body) {
      const streamed = await consumeOllamaStream({ getReader: () => response.body!.getReader() }, input.onDelta, response.headers, requestSignal);
      if (circuits) {
        const timedOut = requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError";
        if (timedOut) circuits.failure(circuitKey, { status: null });
        else circuits.success(circuitKey);
      }
      return { ...streamed, ...route, dispatched: true };
    }
    let raw: string;
    try {
      raw = await readBoundedProviderText(response);
    } catch (caught) {
      if (circuits) {
        if (caught instanceof Error && caught.name === "TimeoutError") circuits.failure(circuitKey, { status: null });
        else circuits.success(circuitKey);
      }
      const oversized = caught instanceof Error && caught.message.includes("exceeded the supported byte limit");
      return { ...route, dispatched: true, ok: false, text: "", ...responseReceipt, error: oversized ? "Local model runner returned a response larger than the supported limit." : "Local model runner returned an unreadable response.", model: "model unknown" };
    }
    circuits?.success(circuitKey);
    try {
      if (raw.length > 500_000) return { ...route, dispatched: true, ok: false, text: "", ...responseReceipt, error: "Local model runner returned a response larger than the supported limit.", model: "model unknown" };
      const json = JSON.parse(raw) as { text?: unknown; response?: unknown; model?: unknown };
      const text = typeof json?.text === "string" ? json.text.trim() : nativeOllama && typeof json?.response === "string" ? json.response.trim() : "";
      const receipt = readProviderReceipt("ollama", json, response.headers);
      if (text) input.onDelta?.(text);
      return text ? { ...route, dispatched: true, ok: true, text, error: "", ...receipt, ...(input.onDelta ? { delivery: "buffered" as const } : {}), model: reportedModel(json.model) } : { ...route, dispatched: true, ok: false, text: "", ...receipt, error: "Local model runner returned no text. Nothing was substituted.", model: "model unknown" };
    } catch {
      return { ...route, dispatched: true, ok: false, text: "", ...responseReceipt, error: "Local model runner returned an unreadable response.", model: "model unknown" };
    }
  }
  return { dispatched: false, ok: false, text: "", error: "That model is not a routed runner. Nothing was substituted.", model: input.id };
}
