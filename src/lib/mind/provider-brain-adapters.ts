import type {
  AdapterDispatchResult,
  AdapterProbe,
  BrainTask,
  CapabilityMap,
  CostEstimate,
  ProviderBrainAdapter,
} from "./provider-brain.ts";

export type ProviderApiProtocol = "openai-compatible" | "gemini" | "anthropic" | "ollama";
export interface ProviderApiPreset {
  id: string;
  label: string;
  protocol: ProviderApiProtocol;
  baseUrl: string;
  currency: string;
  defaultModel: string;
  supportsTools: boolean;
}
export const PROVIDER_API_PRESETS: Readonly<Record<string, ProviderApiPreset>> = Object.freeze({
  openai: { id: "openai", label: "OpenAI API", protocol: "openai-compatible", baseUrl: "https://api.openai.com/v1", currency: "USD", defaultModel: "gpt-4.1-mini", supportsTools: true },
  groq: { id: "groq", label: "Groq API", protocol: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", currency: "USD", defaultModel: "llama-3.3-70b-versatile", supportsTools: true },
  openrouter: { id: "openrouter", label: "OpenRouter API", protocol: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1", currency: "USD", defaultModel: "openai/gpt-4.1-mini", supportsTools: true },
  gemini: { id: "gemini", label: "Google Gemini API", protocol: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", currency: "USD", defaultModel: "gemini-2.5-flash", supportsTools: true },
  anthropic: { id: "anthropic", label: "Anthropic API", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1", currency: "USD", defaultModel: "claude-sonnet-4-5", supportsTools: true },
  ollama: { id: "ollama", label: "Ollama local API", protocol: "ollama", baseUrl: "http://127.0.0.1:11434", currency: "USD", defaultModel: "llama3.2", supportsTools: false },
});

export interface ProviderCredentialSource {
  getCredential(providerId: string): Promise<string | null>;
}
export type ProviderFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;
export interface ProviderRate {
  inputPerMillion: number;
  outputPerMillion: number;
}
export interface OfficialApiAdapterOptions {
  preset: ProviderApiPreset;
  credentials: ProviderCredentialSource;
  fetcher?: ProviderFetch;
  model?: string;
  rate?: ProviderRate;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

/** Official API adapter only. It never reads browser cookies, spoofs a user agent, or bypasses provider challenges. */
export class OfficialProviderApiAdapter implements ProviderBrainAdapter {
  readonly id: string;
  #preset: ProviderApiPreset;
  #credentials: ProviderCredentialSource;
  #fetch: ProviderFetch;
  #model: string;
  #rate: ProviderRate;
  #timeoutMs: number;
  #maxResponseBytes: number;
  #lastCredentialPresent = false;

  constructor(options: OfficialApiAdapterOptions) {
    this.#preset = options.preset;
    this.id = options.preset.id;
    this.#credentials = options.credentials;
    this.#fetch = options.fetcher ?? fetch;
    this.#model = options.model ?? options.preset.defaultModel;
    this.#rate = options.rate ?? { inputPerMillion: 0, outputPerMillion: 0 };
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#maxResponseBytes = options.maxResponseBytes ?? 2_000_000;
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(this.id)) throw new Error("Invalid provider preset id");
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs < 1000 || this.#timeoutMs > 120_000) throw new Error("Invalid provider request timeout");
    if (!Number.isSafeInteger(this.#maxResponseBytes) || this.#maxResponseBytes < 1024 || this.#maxResponseBytes > 10_000_000) throw new Error("Invalid provider response limit");
    if (!Number.isFinite(this.#rate.inputPerMillion) || this.#rate.inputPerMillion < 0 || !Number.isFinite(this.#rate.outputPerMillion) || this.#rate.outputPerMillion < 0) throw new Error("Invalid provider token rates");
    const base = new URL(this.#preset.baseUrl);
    if (base.protocol !== "https:" && !(this.#preset.protocol === "ollama" && base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))) throw new Error("Provider API endpoints must use HTTPS; Ollama may use loopback HTTP");
  }

  async #credential(): Promise<string | null> {
    const value = await this.#credentials.getCredential(this.id);
    this.#lastCredentialPresent = Boolean(value && value.trim());
    return this.#lastCredentialPresent ? value!.trim() : null;
  }

  #headers(credential: string | null, json = true): Headers {
    const headers = new Headers();
    if (json) headers.set("content-type", "application/json");
    if (credential) {
      if (this.#preset.protocol === "anthropic") {
        headers.set("x-api-key", credential);
        headers.set("anthropic-version", "2023-06-01");
      } else if (this.#preset.protocol === "gemini") headers.set("x-goog-api-key", credential);
      else if (this.#preset.protocol !== "ollama") headers.set("authorization", `Bearer ${credential}`);
    }
    return headers;
  }

  async #request(path: string, init: RequestInit, credential: string | null): Promise<{ response: Response; body: Record<string, unknown> | null }> {
    const url = new URL(path.replace(/^\/+/, ""), this.#preset.baseUrl.endsWith("/") ? this.#preset.baseUrl : this.#preset.baseUrl + "/");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("Provider API request timed out")), this.#timeoutMs);
    const upstream = init.signal;
    const abort = () => controller.abort(upstream?.reason);
    if (upstream?.aborted) abort(); else upstream?.addEventListener("abort", abort, { once: true });
    try {
      const response = await this.#fetch(url, { ...init, headers: this.#headers(credential, init.body !== undefined), signal: controller.signal });
      const text = await response.text();
      if (new TextEncoder().encode(text).byteLength > this.#maxResponseBytes) throw new Error("Provider response exceeded the configured size limit");
      let body: Record<string, unknown> | null = null;
      if (text) {
        try { const parsed: unknown = JSON.parse(text); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>; }
        catch { body = { message: text.slice(0, 2000) }; }
      }
      return { response, body };
    } finally {
      clearTimeout(timeout);
      upstream?.removeEventListener("abort", abort);
    }
  }

  async probe(): Promise<AdapterProbe> {
    const credential = await this.#credential();
    if (!credential && this.#preset.protocol !== "ollama") return { reachable: false, contractValid: false, failureType: "auth-expired", capabilities: { models: [], agenticSurfaces: {}, usage: {}, currency: this.#preset.currency }, raw: { configured: false } };
    const endpoint = this.#preset.protocol === "ollama" ? "api/tags" : this.#preset.protocol === "gemini" ? "models" : this.#preset.protocol === "anthropic" ? "models" : "models";
    try {
      const { response, body } = await this.#request(endpoint, { method: "GET" }, credential);
      if (!response.ok) return { reachable: response.status < 500, contractValid: false, failureType: response.status === 401 || response.status === 403 ? "auth-expired" : response.status === 429 ? "cap-hit" : response.status >= 500 ? "outage" : "unknown", capabilities: { models: [], agenticSurfaces: {}, usage: {}, currency: this.#preset.currency }, raw: { status: response.status } };
      const models = this.#readModels(body);
      if (!models.length) return { reachable: true, contractValid: false, failureType: "dom-break", capabilities: { models: [], agenticSurfaces: {}, usage: {}, currency: this.#preset.currency }, raw: { reason: "No models returned by official model-list endpoint." } };
      const selected = models.includes(this.#model) ? this.#model : models[0];
      const capabilities: Omit<CapabilityMap, "providerId" | "snapshotId" | "probedAt"> = {
        models, selectedModel: selected, agenticSurfaces: { "tool-calling": this.#preset.supportsTools, "browser-agent": false, "file-write": false, "code-execution": false },
        usage: {}, currency: this.#preset.currency, metadata: { protocol: this.#preset.protocol, endpoint: endpoint },
      };
      return { reachable: true, contractValid: true, capabilities };
    } catch (error) {
      return { reachable: false, contractValid: false, failureType: "outage", capabilities: { models: [], agenticSurfaces: {}, usage: {}, currency: this.#preset.currency }, raw: { error: error instanceof Error ? error.message : "Provider probe failed" } };
    }
  }

  #readModels(body: Record<string, unknown> | null): string[] {
    if (!body) return [];
    const data = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
    return data.map(item => {
      if (!item || typeof item !== "object") return "";
      const value = item as Record<string, unknown>;
      const name = value.id ?? value.name ?? value.model;
      return typeof name === "string" ? name.replace(/^models\//, "") : "";
    }).filter(Boolean).slice(0, 500);
  }

  async dispatch(task: BrainTask): Promise<AdapterDispatchResult> {
    const credential = await this.#credential();
    if (!credential && this.#preset.protocol !== "ollama") return { ok: false, dispatched: false, failureType: "auth-expired", rawResponse: { configured: false } };
    const model = typeof task.metadata?.model === "string" ? task.metadata.model : this.#model;
    let endpoint: string, body: Record<string, unknown>;
    switch (this.#preset.protocol) {
      case "gemini":
        endpoint = `models/${encodeURIComponent(model)}:generateContent`;
        body = { contents: [{ role: "user", parts: [{ text: task.prompt }] }] };
        break;
      case "anthropic":
        endpoint = "messages";
        body = { model, max_tokens: 4096, messages: [{ role: "user", content: task.prompt }] };
        break;
      case "ollama":
        endpoint = "api/chat";
        body = { model, stream: false, messages: [{ role: "user", content: task.prompt }] };
        break;
      default:
        endpoint = "chat/completions";
        body = { model, messages: [{ role: "user", content: task.prompt }] };
    }
    try {
      const { response, body: result } = await this.#request(endpoint, { method: "POST", body: JSON.stringify(body), signal: task.signal }, credential);
      const usage = (result?.usage && typeof result.usage === "object" ? result.usage : {}) as Record<string, unknown>;
      const inputTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0);
      const outputTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0);
      const cost = (Math.max(0, inputTokens) * this.#rate.inputPerMillion + Math.max(0, outputTokens) * this.#rate.outputPerMillion) / 1_000_000;
      const failureType = response.status === 401 || response.status === 403 ? "auth-expired" : response.status === 402 || response.status === 429 ? "cap-hit" : response.status >= 500 ? "outage" : undefined;
      return { ok: response.ok, dispatched: true, httpStatus: response.status, ...(failureType ? { failureType } : {}), rawResponse: { provider: this.id, model, result, usage }, cost, currency: this.#preset.currency };
    } catch (error) {
      return { ok: false, dispatched: true, failureType: task.signal?.aborted ? "outage" : "outage", rawResponse: { error: error instanceof Error ? error.message : "Provider API request failed" } };
    }
  }

  async healthCheck() {
    const credential = await this.#credential();
    if (!credential && this.#preset.protocol !== "ollama") return { reachable: false, contractValid: false, challengeDetected: true, detail: "Provider credential is not configured." };
    try {
      const { response } = await this.#request(this.#preset.protocol === "ollama" ? "api/tags" : "models", { method: "GET" }, credential);
      return { reachable: response.status < 500, contractValid: response.ok, challengeDetected: response.status === 401 || response.status === 403, detail: response.ok ? "Official provider API is reachable." : `Provider returned HTTP ${response.status}.` };
    } catch { return { reachable: false, contractValid: false, detail: "Provider API health probe failed." }; }
  }

  async estimateCost(task: BrainTask): Promise<CostEstimate | null> {
    if (this.#preset.protocol === "ollama") return { amount: 0, currency: this.#preset.currency };
    if (!this.#rate.inputPerMillion && !this.#rate.outputPerMillion) return null;
    const inputTokens = Math.ceil(task.prompt.length / 4);
    const amount = inputTokens * this.#rate.inputPerMillion / 1_000_000;
    return { amount, currency: this.#preset.currency };
  }
}
