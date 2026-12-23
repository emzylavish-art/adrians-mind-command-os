/**
 * Live HTTPS xAI (Grok) adapter for the unified Roadmap §2 AI Hub router.
 *
 * Security & honesty invariants:
 *  - Never logs, echoes, or returns API keys.
 *  - Fails closed with dispatched: false when XAI_API_KEY is missing.
 *  - Never fabricates success or falls back to dry-run responses on error.
 *  - Bounds token usage (max_tokens: 24) and request time (15s AbortSignal).
 */

import type {
  AdapterDispatchResult,
  AdapterProbe,
  BrainFailureType,
  BrainTask,
  ProviderBrainAdapter,
} from "./provider-brain.ts";
import { resolveXaiInferenceApiKey } from "./media/xai-key.ts";

export const DEFAULT_XAI_MODEL = "grok-4.20-0309-non-reasoning";
const XAI_CHAT_ENDPOINT = "https://api.x.ai/v1/chat/completions";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1_000_000;

export interface LiveReplyProof {
  verified: boolean;
  provider: string;
  model: string | null;
  httpStatus: number | null;
  latencyMs: number | null;
  preview: string | null;
  reason: string;
}

function classifyHttpFailure(status: number): BrainFailureType {
  if (status === 401 || status === 403) return "auth-expired";
  if (status === 402 || status === 429) return "cap-hit";
  if (status >= 500) return "outage";
  return "unknown";
}

function safePreview(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 120);
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers?.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error("Live Grok response exceeded the configured size limit.");
  }
  const reader = response.body?.getReader();
  if (!reader) return response.json();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Live Grok response exceeded the configured size limit.");
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join("")) as unknown;
  } finally { reader.releaseLock(); }
}

export interface XaiLiveAdapterOptions {
  apiKey?: string | null;
  model?: string;
  endpoint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function createXaiLiveBrainAdapter(options: XaiLiveAdapterOptions = {}): ProviderBrainAdapter & {
  lastProof(): LiveReplyProof | null;
} {
  const model = options.model?.trim() || DEFAULT_XAI_MODEL;
  const endpoint = options.endpoint ?? XAI_CHAT_ENDPOINT;
  const timeoutMs = Math.max(1_000, Math.min(30_000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const getKey = () => (options.apiKey !== undefined ? options.apiKey?.trim() || undefined : resolveXaiInferenceApiKey());
  const transport = options.fetchImpl ?? fetch;
  let proof: LiveReplyProof | null = null;

  async function probe(): Promise<AdapterProbe> {
    const key = getKey();
    if (!key) {
      return {
        reachable: false,
        contractValid: false,
        failureType: "auth-expired",
        capabilities: {
          models: [],
          agenticSurfaces: { chat: false, tools: false },
          usage: {},
          currency: "USD",
        },
        raw: { error: "XAI_API_KEY is not configured." },
      };
    }
    return {
      reachable: true,
      contractValid: true,
      capabilities: {
        models: [model],
        selectedModel: model,
        agenticSurfaces: { chat: true, tools: false },
        usage: {},
        currency: "USD",
      },
    };
  }

  async function healthCheck() {
    const key = getKey();
    if (!key) {
      return { reachable: false, contractValid: false, detail: "XAI_API_KEY is not configured." };
    }
    return { reachable: true, contractValid: true, detail: `Key configured for ${model}; live reply unverified until dispatched.` };
  }

  async function dispatch(task: BrainTask): Promise<AdapterDispatchResult> {
    const key = getKey();
    if (!key) {
      proof = {
        verified: false,
        provider: "grok",
        model,
        httpStatus: null,
        latencyMs: null,
        preview: null,
        reason: "XAI_API_KEY is not configured — provider is unavailable.",
      };
      return {
        ok: false,
        dispatched: false,
        failureType: "auth-expired",
        rawResponse: { error: proof.reason },
      };
    }
    const parsedUrl = new URL(endpoint);
    if (parsedUrl.protocol !== "https:") {
      proof = {
        verified: false,
        provider: "grok",
        model,
        httpStatus: null,
        latencyMs: null,
        preview: null,
        reason: "Live provider endpoint must use HTTPS.",
      };
      return {
        ok: false,
        dispatched: false,
        failureType: "unknown",
        rawResponse: { error: proof.reason },
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException("The provider request timed out.", "TimeoutError")), timeoutMs);
    const started = Date.now();
    try {
      const response = await transport(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: task.prompt.slice(0, 512) }],
          max_tokens: 24,
          temperature: 0,
          stream: false,
        }),
        signal: task.signal ? AbortSignal.any([task.signal, controller.signal]) : controller.signal,
      });
      const latencyMs = Date.now() - started;
      if (!response.ok) {
        const failureType = classifyHttpFailure(response.status);
        proof = {
          verified: false,
          provider: "grok",
          model,
          httpStatus: response.status,
          latencyMs,
          preview: null,
          reason: `Live Grok probe returned HTTP ${response.status}.`,
        };
        return {
          ok: false,
          dispatched: true,
          httpStatus: response.status,
          failureType,
          rawResponse: { error: proof.reason, status: response.status },
        };
      }
      let payload: unknown;
      try {
        payload = await readBoundedJson(response);
      } catch (caught) {
        const callerAborted = task.signal?.aborted === true && !controller.signal.aborted;
        const timedOut = !callerAborted && (controller.signal.aborted || (caught instanceof Error && caught.name === "TimeoutError"));
        const oversized = caught instanceof Error && caught.message.includes("exceeded the configured size limit");
        proof = {
          verified: false,
          provider: "grok",
          model,
          httpStatus: response.status,
          latencyMs,
          preview: null,
          reason: callerAborted ? "Live Grok probe was canceled by its caller before a verified reply." : timedOut ? `Live Grok probe timed out after ${timeoutMs} ms while reading the response.` : oversized ? "Live Grok probe response exceeded the configured size limit." : "Live Grok probe returned invalid JSON.",
        };
        return {
          ok: false,
          dispatched: true,
          httpStatus: response.status,
          failureType: callerAborted ? "unknown" : timedOut ? "outage" : "dom-break",
          rawResponse: { error: proof.reason },
        };
      }
      const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
      const choices = Array.isArray(record?.choices) ? record.choices : [];
      const first = choices[0] && typeof choices[0] === "object" ? (choices[0] as Record<string, unknown>) : null;
      const message = first?.message && typeof first.message === "object" ? (first.message as Record<string, unknown>) : null;
      const content = typeof message?.content === "string" ? safePreview(message.content) : "";
      const returnedModel = typeof record?.model === "string" && record.model.trim() ? record.model.trim() : model;
      if (!content) {
        proof = {
          verified: false,
          provider: "grok",
          model: returnedModel,
          httpStatus: response.status,
          latencyMs,
          preview: null,
          reason: "Live Grok response did not contain assistant reply text.",
        };
        return {
          ok: false,
          dispatched: true,
          httpStatus: response.status,
          failureType: "dom-break",
          rawResponse: { error: proof.reason },
        };
      }
      proof = {
        verified: true,
        provider: "grok",
        model: returnedModel,
        httpStatus: response.status,
        latencyMs,
        preview: content,
        reason: `Verified live reply from ${returnedModel} in ${latencyMs} ms.`,
      };
      return {
        ok: true,
        dispatched: true,
        httpStatus: response.status,
        cost: 0,
        currency: "USD",
        rawResponse: { text: content, model: returnedModel, latencyMs },
      };
    } catch (error) {
      const latencyMs = Date.now() - started;
      const callerAborted = task.signal?.aborted === true && !controller.signal.aborted;
      const aborted = !callerAborted && (controller.signal.aborted || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")));
      proof = {
        verified: false,
        provider: "grok",
        model,
        httpStatus: null,
        latencyMs,
        preview: null,
        reason: callerAborted ? "Live Grok probe was canceled by its caller before a verified reply." : aborted ? `Live Grok probe timed out after ${timeoutMs} ms.` : "Live Grok probe could not reach api.x.ai.",
      };
      return {
        ok: false,
        dispatched: true,
        failureType: callerAborted ? "unknown" : "outage",
        rawResponse: { error: proof.reason },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    probe,
    healthCheck,
    dispatch,
    lastProof: () => proof,
  };
}
