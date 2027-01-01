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
  xai: { id: "xai", label: "xAI (Grok) API", protocol: "openai-compatible", baseUrl: "https://api.x.ai/v1", currency: "USD", defaultModel: "grok-3-mini", supportsTools: true },
  deepseek: { id: "deepseek", label: "DeepSeek API", protocol: "openai-compatible", baseUrl: "https://api.deepseek.com/v1", currency: "USD", defaultModel: "deepseek-chat", supportsTools: true },
  groq: { id: "groq", label: "Groq API", protocol: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", currency: "USD", defaultModel: "llama-3.3-70b-versatile", supportsTools: true },
  openrouter: { id: "openrouter", label: "OpenRouter API", protocol: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1", currency: "USD", defaultModel: "openai/gpt-4.1-mini", supportsTools: true },
  kimi: { id: "kimi", label: "Moonshot Kimi API", protocol: "openai-compatible", baseUrl: "https://api.moonshot.ai/v1", currency: "USD", defaultModel: "kimi-k2.5", supportsTools: true },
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
type ProviderRequestFailure = Error & { callerAborted?: true; providerTimeout?: true };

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
    return value && value.trim() ? value.trim() : null;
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

  async #readResponseText(response: Response): Promise<string> {
    const declaredLength = Number(response.headers?.get("content-length") ?? 0);
    if (Number.isFinite(declaredLength) && declaredLength > this.#maxResponseBytes) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error("Provider response exceeded the configured size limit");
    }
    const reader = response.body?.getReader();
    if (!reader) {
        const text = await response.text();
        if (new TextEncoder().encode(text).byteLength > this.#maxResponseBytes) throw new Error("Provider response exceeded the configured size limit");
        return text;
    }
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > this.#maxResponseBytes) {
          void reader.cancel().catch(() => undefined);
          throw new Error("Provider response exceeded the configured size limit");
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
      return chunks.join("");
    } finally { reader.releaseLock(); }
  }

  async #request(path: string, init: RequestInit, credential: string | null): Promise<{ response: Response; body: Record<string, unknown> | null }> {
    const url = new URL(path.replace(/^\/+/, ""), this.#preset.baseUrl.endsWith("/") ? this.#preset.baseUrl : this.#preset.baseUrl + "/");
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort(new DOMException("Provider API request timed out", "TimeoutError"));
    }, this.#timeoutMs);
    const upstream = init.signal;
    const abort = () => controller.abort(upstream?.reason);
    if (upstream?.aborted) abort(); else upstream?.addEventListener("abort", abort, { once: true });
    try {
      const response = await this.#fetch(url, { ...init, redirect: "error", headers: this.#headers(credential, init.body !== undefined), signal: controller.signal });
      const text = await this.#readResponseText(response);
      let body: Record<string, unknown> | null = null;
      if (text) {
        try { const parsed: unknown = JSON.parse(text); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>; }
        catch { body = { message: text.slice(0, 2000) }; }
      }
      return { response, body };
    } catch (caught) {
      if (upstream?.aborted) throw Object.assign(new Error("Provider API request canceled by caller"), { callerAborted: true }) as ProviderRequestFailure;
      if (timedOut) throw Object.assign(new Error("Provider API request timed out"), { providerTimeout: true }) as ProviderRequestFailure;
      throw caught;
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
    const requestedTools = task.metadata?.tools;
    if (requestedTools !== undefined && (!Array.isArray(requestedTools) || requestedTools.length > 32 || !this.#preset.supportsTools)) {
      return { ok: false, dispatched: false, failureType: "unknown", rawResponse: { reason: "Tool declarations are unsupported or exceed the 32-tool limit." } };
    }
    let tools: Array<{ name: string; description: string; parameters: unknown }>;
    try {
      tools = (requestedTools ?? []).map((tool: unknown) => {
        if (!tool || typeof tool !== "object" || Array.isArray(tool)) throw new Error("Invalid tool declaration");
        const item = tool as Record<string, unknown>;
        const fn = item.function && typeof item.function === "object" ? item.function as Record<string, unknown> : item;
        if (typeof fn.name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(fn.name) || !fn.parameters || typeof fn.parameters !== "object" || Array.isArray(fn.parameters)) throw new Error("Invalid tool declaration schema");
        return { name: fn.name, description: typeof fn.description === "string" ? fn.description.slice(0, 1000) : "", parameters: fn.parameters };
      });
    } catch {
      return { ok: false, dispatched: false, failureType: "unknown", rawResponse: { reason: "Invalid function tool schema; no provider request was sent." } };
    }
    let endpoint: string, body: Record<string, unknown>;
    switch (this.#preset.protocol) {
      case "gemini":
        endpoint = `models/${encodeURIComponent(model)}:generateContent`;
        body = { contents: [{ role: "user", parts: [{ text: task.prompt }] }], ...(tools.length ? { tools: [{ functionDeclarations: tools.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters })) }] } : {}) };
        break;
      case "anthropic":
        endpoint = "messages";
        body = { model, max_tokens: 4096, messages: [{ role: "user", content: task.prompt }], ...(tools.length ? { tools: tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })) } : {}) };
        break;
      case "ollama":
        endpoint = "api/chat";
        body = { model, stream: false, messages: [{ role: "user", content: task.prompt }] };
        break;
      default:
        endpoint = "chat/completions";
        body = { model, messages: [{ role: "user", content: task.prompt }], ...(tools.length ? { tools: tools.map(tool => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } })), tool_choice: "auto" } : {}) };
    }
    if (task.signal?.aborted) return { ok: false, dispatched: false, failureType: "unknown", rawResponse: { canceled: true } };
    try {
      const { response, body: result } = await this.#request(endpoint, { method: "POST", body: JSON.stringify(body), signal: task.signal }, credential);
      const usageValue = result?.usageMetadata ?? result?.usage;
      const usage = (usageValue && typeof usageValue === "object" ? usageValue : {}) as Record<string, unknown>;
      const inputTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokenCount ?? 0);
      const outputTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? usage.candidatesTokenCount ?? 0);
      const cost = (Math.max(0, inputTokens) * this.#rate.inputPerMillion + Math.max(0, outputTokens) * this.#rate.outputPerMillion) / 1_000_000;
      const failureType = response.status === 401 || response.status === 403 ? "auth-expired" : response.status === 402 || response.status === 429 ? "cap-hit" : response.status >= 500 ? "outage" : undefined;
      return { ok: response.ok, dispatched: true, httpStatus: response.status, ...(failureType ? { failureType } : {}), rawResponse: { provider: this.id, model, result, usage }, cost, currency: this.#preset.currency };
    } catch (error) {
      const callerAborted = Boolean(error && typeof error === "object" && "callerAborted" in error && error.callerAborted === true);
      return { ok: false, dispatched: true, failureType: callerAborted ? "unknown" : "outage", rawResponse: { error: error instanceof Error ? error.message : "Provider API request failed" } };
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


export interface ClaudeCodeRunnerResult { exitCode: number; stdout: string; stderr?: string }
export interface ClaudeCodeRunner {
  /** Host adapter must invoke the official CLI without a shell and must not export or copy OAuth tokens. */
  run(args: string[], signal?: AbortSignal): Promise<ClaudeCodeRunnerResult>;
  authenticationStatus(signal?: AbortSignal): Promise<"authenticated" | "unauthenticated" | "unknown">;
}

async function withProviderDeadline<T>(timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let removeParentAbort: () => void = () => {};
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const reason = new DOMException("Claude Code CLI operation timed out.", "TimeoutError");
      controller.abort(reason);
      reject(reason);
    }, timeoutMs);
  });
  const canceled = parent ? new Promise<never>((_resolve, reject) => {
    const onAbort = () => reject(parent.reason instanceof Error ? parent.reason : new DOMException("Claude Code CLI operation canceled.", "AbortError"));
    if (parent.aborted) onAbort();
    else {
      parent.addEventListener("abort", onAbort, { once: true });
      removeParentAbort = () => parent.removeEventListener("abort", onAbort);
    }
  }) : new Promise<never>(() => undefined);
  try { return await Promise.race([operation(signal), timeout, canceled]); }
  finally { clearTimeout(timer!); removeParentAbort(); }
}

/** Off-device Claude Code adapter. Authentication remains inside the user's official CLI installation. */
export class ClaudeCodeCliAdapter implements ProviderBrainAdapter {
  #runner: ClaudeCodeRunner;
  #model: string;
  #now: () => number;
  #timeoutMs: number;
  constructor(input: { runner: ClaudeCodeRunner; model?: string; now?: () => number; timeoutMs?: number }) {
    this.#runner = input.runner;
    this.#model = input.model ?? "default";
    this.#now = input.now ?? Date.now;
    this.#timeoutMs = input.timeoutMs ?? 8_000;
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs < 10 || this.#timeoutMs > 60_000) throw new Error("Invalid Claude Code CLI timeout");
  }
  async probe(): Promise<AdapterProbe> {
    try {
      const [version, auth] = await withProviderDeadline(this.#timeoutMs, signal => Promise.all([
        this.#runner.run(["--version"], signal),
        this.#runner.authenticationStatus(signal),
      ]));
      if (version.exitCode !== 0) return { reachable: false, contractValid: false, failureType: "outage", capabilities: { models: [], agenticSurfaces: {}, usage: {}, currency: "USD" } };
      if (auth !== "authenticated") return { reachable: true, contractValid: false, failureType: "auth-expired", capabilities: { models: [], agenticSurfaces: {}, usage: {}, currency: "USD" }, raw: { authentication: auth } };
      return { reachable: true, contractValid: true, capabilities: { models: [this.#model], selectedModel: this.#model, agenticSurfaces: { "code-execution": true, "file-write": true, "browser-agent": false, "web-search": false }, usage: {}, currency: "USD", metadata: { transport: "official-claude-code-cli", probedAt: this.#now() } } };
    } catch (error) {
      return { reachable: false, contractValid: false, failureType: "outage", capabilities: { models: [], agenticSurfaces: {}, usage: {}, currency: "USD" }, raw: { error: error instanceof Error ? error.message : "Claude Code CLI probe failed" } };
    }
  }
  async healthCheck() {
    try {
      const auth = await withProviderDeadline(this.#timeoutMs, signal => this.#runner.authenticationStatus(signal));
      return { reachable: auth !== "unknown", contractValid: auth === "authenticated", challengeDetected: auth === "unauthenticated", detail: auth === "authenticated" ? "Official Claude Code CLI authentication is available." : "Claude Code CLI requires local owner re-authentication." };
    } catch {
      return { reachable: false, contractValid: false, detail: "Claude Code CLI health check exceeded its deadline or failed." };
    }
  }
  async dispatch(task: BrainTask): Promise<AdapterDispatchResult> {
    if (task.signal?.aborted) return { ok: false, dispatched: false, failureType: "unknown", rawResponse: { canceled: true } };
    try {
      const result = await withProviderDeadline(
        this.#timeoutMs,
        signal => this.#runner.run(["-p", task.prompt, "--output-format", "json", "--model", this.#model], signal),
        task.signal,
      );
      if (task.signal?.aborted) return { ok: false, dispatched: true, failureType: "unknown", rawResponse: { canceled: true } };
      if (result.exitCode !== 0) return { ok: false, dispatched: true, failureType: "outage", rawResponse: { exitCode: result.exitCode, stderr: (result.stderr ?? "").slice(0, 4000) } };
      let rawResponse: unknown = result.stdout.slice(0, 1_000_000);
      try { rawResponse = JSON.parse(result.stdout); } catch { /* Keep bounded plain-text output for CLI versions without JSON mode. */ }
      return { ok: true, dispatched: true, rawResponse, cost: 0, currency: "USD", executorCost: 0, executorCurrency: "USD" };
    } catch (error) {
      if (task.signal?.aborted) return { ok: false, dispatched: true, failureType: "unknown", rawResponse: { canceled: true } };
      return { ok: false, dispatched: true, failureType: "outage", rawResponse: { error: error instanceof Error ? error.message : "Claude Code CLI execution failed" } };
    }
  }
  async estimateCost(): Promise<CostEstimate> { return { amount: 0, currency: "USD", executorAmount: 0, executorCurrency: "USD" }; }
}
