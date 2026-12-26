import {
  clampOllamaTranscript,
  clampWithoutSplitSurrogate,
  MAX_RAW_VOICE_TRANSCRIPT_CHARS,
  MAX_VOICE_TRANSCRIPT_CHARS,
  stripControlChars,
} from "./limits.ts";
import {
  MAX_OLLAMA_BASE_URL_CHARS,
  ollamaAllowRemoteFromEnv,
  resolveSafeOllamaBase,
} from "./ollama-host.ts";
import { createRequestSignal } from "./request-signal.ts";

export type OllamaConductorConfig = {
  baseUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Optional caller cancellation signal (e.g. barge-in or session teardown). */
  signal?: AbortSignal;
  /** When true, non-loopback hosts are allowed. Defaults from MIND_OLLAMA_ALLOW_REMOTE. */
  allowRemote?: boolean;
  env?: Record<string, string | undefined>;
};

export type OllamaConductorResult =
  | { ok: true; text: string; model: string }
  | { ok: false; error: string; unreachable: boolean };

export const DEFAULT_OLLAMA_BASE = "http://127.0.0.1:11434";
export const DEFAULT_OLLAMA_MODEL = "llama3.2";
export const MAX_OLLAMA_MODEL_CHARS = 128;
export const MAX_OLLAMA_REPLY_CHARS = MAX_VOICE_TRANSCRIPT_CHARS;

const MAX_TIMEOUT_MS = 120_000;

/** @deprecated Prefer ollamaUnreachableMessage(base) so the URL is always concrete. */
export const OLLAMA_UNREACHABLE =
  "Orchestrator needs Ollama running locally; not reachable at http://127.0.0.1:11434. Switch Voice mode to Direct, or start Ollama and try again.";

function safeReadProp<T>(obj: unknown, key: string): T | undefined {
  if (!obj || Array.isArray(obj) || (typeof obj !== "object" && typeof obj !== "function")) {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function getSafeProcessEnv(): Record<string, string | undefined> | undefined {
  try {
    if (typeof process === "undefined" || !process || typeof process !== "object") return undefined;
    const env = (process as { env?: unknown }).env;
    return env && typeof env === "object" && !Array.isArray(env)
      ? (env as Record<string, string | undefined>)
      : undefined;
  } catch {
    return undefined;
  }
}

function getSafeGlobalFetch(): typeof fetch | undefined {
  try {
    return typeof fetch === "function" ? fetch : undefined;
  } catch {
    return undefined;
  }
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return safeReadProp<boolean>(signal, "aborted") === true;
}

function freezeResult<T extends OllamaConductorResult>(result: T): T {
  return Object.freeze(result);
}

export function ollamaUnreachableMessage(baseUrl: string = DEFAULT_OLLAMA_BASE): string {
  const cleaned =
    typeof baseUrl === "string" && baseUrl.length <= MAX_OLLAMA_BASE_URL_CHARS
      ? stripControlChars(baseUrl).replace(/[\r\n\t]+/g, "").trim().replace(/\/+$/, "")
      : "";
  let base = cleaned || DEFAULT_OLLAMA_BASE;
  if (cleaned) {
    try {
      const parsed = new URL(cleaned);
      if (parsed.username || parsed.password) {
        const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
        base = `${parsed.protocol}//${parsed.host}${path}`;
      }
    } catch {
      /* keep control-stripped display string */
    }
  }
  return `Orchestrator needs Ollama running locally; not reachable at ${base}. Switch Voice mode to Direct, or start Ollama and try again.`;
}

function normalizeModel(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > MAX_OLLAMA_MODEL_CHARS) return DEFAULT_OLLAMA_MODEL;
  const cleaned = stripControlChars(raw).replace(/[\r\n\t]+/g, " ").trim();
  return cleaned || DEFAULT_OLLAMA_MODEL;
}

function normalizeTimeoutMs(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(1, Math.min(MAX_TIMEOUT_MS, Math.trunc(raw)));
}

function safeCancelBody(response: Response | null | undefined): void {
  try {
    const body = safeReadProp<ReadableStream<Uint8Array> | null>(response, "body");
    const cancel = safeReadProp<(() => unknown) | undefined>(body, "cancel");
    if (typeof cancel === "function") {
      void Promise.resolve(cancel.call(body)).catch(() => undefined);
    }
  } catch {
    /* ignore */
  }
}

function resolveBase(config: OllamaConductorConfig) {
  const rawEnv = safeReadProp<unknown>(config, "env");
  const env =
    rawEnv && typeof rawEnv === "object" && !Array.isArray(rawEnv)
      ? (rawEnv as Record<string, string | undefined>)
      : getSafeProcessEnv();
  const rawAllowRemote = safeReadProp<unknown>(config, "allowRemote");
  const allowRemote =
    typeof rawAllowRemote === "boolean" ? rawAllowRemote : ollamaAllowRemoteFromEnv(env);
  const baseUrl = safeReadProp<string | null | undefined>(config, "baseUrl");
  return resolveSafeOllamaBase(baseUrl, { allowRemote, fallback: DEFAULT_OLLAMA_BASE });
}

export async function runOllamaConductor(
  transcript: string,
  config: OllamaConductorConfig = {},
): Promise<OllamaConductorResult> {
  const cfg: OllamaConductorConfig = config && typeof config === "object" && !Array.isArray(config) ? config : {};
  const rawSignal = safeReadProp<unknown>(cfg, "signal");
  const signal =
    rawSignal && typeof rawSignal === "object" && !Array.isArray(rawSignal)
      ? (rawSignal as AbortSignal)
      : undefined;
  if (isSignalAborted(signal)) {
    return freezeResult({ ok: false, error: "Orchestrator request was canceled.", unreachable: false });
  }
  const text = clampOllamaTranscript(transcript);
  if (!text) return freezeResult({ ok: false, error: "Nothing to conduct.", unreachable: false });
  const resolved = resolveBase(cfg);
  if (!resolved.ok) return freezeResult({ ok: false, error: resolved.error, unreachable: false });
  const model = normalizeModel(safeReadProp<unknown>(cfg, "model"));
  const rawFetch = safeReadProp<typeof fetch>(cfg, "fetchImpl");
  const fetchImpl = rawFetch ?? getSafeGlobalFetch();
  if (typeof fetchImpl !== "function") {
    return freezeResult({
      ok: false,
      error: "Orchestrator request could not be sent (fetch is unavailable).",
      unreachable: false,
    });
  }
  const timeoutMs = normalizeTimeoutMs(safeReadProp<unknown>(cfg, "timeoutMs"), 20_000);
  const base = resolved.base;
  const reqSignal = createRequestSignal(timeoutMs, signal);
  try {
    let response: Response;
    try {
      response = await fetchImpl(`${base}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: reqSignal.signal,
        body: JSON.stringify({
          model,
          stream: false,
          messages: [
            {
              role: "system",
              content: "You are a terse voice conductor. Reply in one short spoken sentence.",
            },
            { role: "user", content: text },
          ],
        }),
      });
    } catch {
      if (isSignalAborted(signal)) {
        return freezeResult({ ok: false, error: "Orchestrator request was canceled.", unreachable: false });
      }
      return freezeResult({ ok: false, error: ollamaUnreachableMessage(base), unreachable: true });
    }
    if (isSignalAborted(signal)) {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: "Orchestrator request was canceled.", unreachable: false });
    }
    if (!response || typeof response !== "object" || Array.isArray(response)) {
      return freezeResult({ ok: false, error: ollamaUnreachableMessage(base), unreachable: true });
    }
    const respOk = safeReadProp<boolean>(response, "ok") === true;
    if (!respOk) {
      safeCancelBody(response);
      const rawStatus = safeReadProp<unknown>(response, "status");
      const status =
        typeof rawStatus === "number" && Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
          ? rawStatus
          : 0;
      return freezeResult({
        ok: false,
        error: `Ollama returned ${status} at ${base}. Orchestrator did not complete. Switch Voice mode to Direct, or fix Ollama and try again.`,
        unreachable: status === 0 || status >= 500,
      });
    }
    let payload: unknown;
    try {
      const jsonFn = safeReadProp<(() => Promise<unknown>) | undefined>(response, "json");
      if (typeof jsonFn !== "function") {
        throw new Error("response.json is not a function");
      }
      payload = await jsonFn.call(response);
    } catch {
      if (isSignalAborted(signal)) {
        safeCancelBody(response);
        return freezeResult({ ok: false, error: "Orchestrator request was canceled.", unreachable: false });
      }
      return freezeResult({
        ok: false,
        error: "Ollama returned a response that could not be read.",
        unreachable: false,
      });
    }
    if (isSignalAborted(signal)) {
      return freezeResult({ ok: false, error: "Orchestrator request was canceled.", unreachable: false });
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return freezeResult({
        ok: false,
        error: "Ollama returned a response that could not be read.",
        unreachable: false,
      });
    }
    const rawMessage = safeReadProp<unknown>(payload, "message");
    const message =
      rawMessage && typeof rawMessage === "object" && !Array.isArray(rawMessage)
        ? rawMessage
        : null;
    const rawContentValue = safeReadProp<unknown>(message, "content");
    const rawContent =
      typeof rawContentValue === "string"
        ? clampWithoutSplitSurrogate(rawContentValue, MAX_RAW_VOICE_TRANSCRIPT_CHARS)
        : "";
    const reply = clampWithoutSplitSurrogate(stripControlChars(rawContent).trim(), MAX_OLLAMA_REPLY_CHARS);
    if (!reply) {
      return freezeResult({ ok: false, error: "Ollama returned an empty reply.", unreachable: false });
    }
    const rawModel = safeReadProp<unknown>(payload, "model");
    const cleanedModel =
      typeof rawModel === "string" && rawModel.length <= MAX_OLLAMA_MODEL_CHARS
        ? stripControlChars(rawModel).replace(/[\r\n\t]+/g, " ").trim()
        : "";
    const responseModel = cleanedModel || model;
    return freezeResult({ ok: true, text: reply, model: responseModel });
  } finally {
    reqSignal.cleanup();
  }
}

/** Lightweight reachability check (GET /api/tags). Does not spend a chat turn. */
export async function probeOllamaConductor(
  config: OllamaConductorConfig = {},
): Promise<OllamaConductorResult> {
  const cfg: OllamaConductorConfig = config && typeof config === "object" && !Array.isArray(config) ? config : {};
  const rawSignal = safeReadProp<unknown>(cfg, "signal");
  const signal =
    rawSignal && typeof rawSignal === "object" && !Array.isArray(rawSignal)
      ? (rawSignal as AbortSignal)
      : undefined;
  if (isSignalAborted(signal)) {
    return freezeResult({ ok: false, error: "Orchestrator probe was canceled.", unreachable: false });
  }
  const resolved = resolveBase(cfg);
  if (!resolved.ok) return freezeResult({ ok: false, error: resolved.error, unreachable: false });
  const rawFetch = safeReadProp<typeof fetch>(cfg, "fetchImpl");
  const fetchImpl = rawFetch ?? getSafeGlobalFetch();
  if (typeof fetchImpl !== "function") {
    return freezeResult({
      ok: false,
      error: "Orchestrator probe could not be sent (fetch is unavailable).",
      unreachable: false,
    });
  }
  const timeoutMs = normalizeTimeoutMs(safeReadProp<unknown>(cfg, "timeoutMs"), 3_000);
  const model = normalizeModel(safeReadProp<unknown>(cfg, "model"));
  const base = resolved.base;
  const reqSignal = createRequestSignal(timeoutMs, signal);
  try {
    const response = await fetchImpl(`${base}/api/tags`, {
      method: "GET",
      signal: reqSignal.signal,
    });
    safeCancelBody(response);
    if (isSignalAborted(signal)) {
      return freezeResult({ ok: false, error: "Orchestrator probe was canceled.", unreachable: false });
    }
    const respOk =
      response &&
      typeof response === "object" &&
      !Array.isArray(response) &&
      safeReadProp<boolean>(response, "ok") === true;
    if (!respOk) {
      return freezeResult({ ok: false, error: ollamaUnreachableMessage(base), unreachable: true });
    }
    return freezeResult({ ok: true, text: "ok", model });
  } catch {
    if (isSignalAborted(signal)) {
      return freezeResult({ ok: false, error: "Orchestrator probe was canceled.", unreachable: false });
    }
    return freezeResult({ ok: false, error: ollamaUnreachableMessage(base), unreachable: true });
  } finally {
    reqSignal.cleanup();
  }
}
