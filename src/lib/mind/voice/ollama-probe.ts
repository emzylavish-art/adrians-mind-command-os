import { stripControlChars } from "./limits.ts";
import { DEFAULT_OLLAMA_BASE, ollamaUnreachableMessage } from "./ollama-conductor.ts";
import {
  MAX_OLLAMA_BASE_URL_CHARS,
  ollamaAllowRemoteFromEnv,
  resolveSafeOllamaBase,
} from "./ollama-host.ts";
import { createRequestSignal } from "./request-signal.ts";

export type OllamaProbeResult =
  | { ok: true; baseUrl: string }
  | { ok: false; baseUrl: string; error: string; hint: string };

const MAX_PROBE_TIMEOUT_MS = 30_000;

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

function freezeResult<T extends OllamaProbeResult>(result: T): T {
  return Object.freeze(result);
}

function normalizeProbeTimeoutMs(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(1, Math.min(MAX_PROBE_TIMEOUT_MS, Math.trunc(raw)));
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

/** Short reachability check for Orchestrator mode (GET /api/tags). */
export async function probeOllama(options?: {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  allowRemote?: boolean;
  env?: Record<string, string | undefined>;
}): Promise<OllamaProbeResult> {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const rawEnv = safeReadProp<unknown>(opts, "env");
  const env =
    rawEnv && typeof rawEnv === "object" && !Array.isArray(rawEnv)
      ? (rawEnv as Record<string, string | undefined>)
      : getSafeProcessEnv();
  const rawAllowRemote = safeReadProp<unknown>(opts, "allowRemote");
  const allowRemote =
    typeof rawAllowRemote === "boolean" ? rawAllowRemote : ollamaAllowRemoteFromEnv(env);
  const rawBaseUrl = safeReadProp<string | null | undefined>(opts, "baseUrl");
  const resolved = resolveSafeOllamaBase(rawBaseUrl, {
    allowRemote,
    fallback: DEFAULT_OLLAMA_BASE,
  });
  if (!resolved.ok) {
    const rawBase =
      typeof rawBaseUrl === "string" && rawBaseUrl.length <= MAX_OLLAMA_BASE_URL_CHARS
        ? stripControlChars(rawBaseUrl).replace(/[\r\n\t]+/g, "").trim()
        : "";
    let safeBase = rawBase || DEFAULT_OLLAMA_BASE;
    if (rawBase) {
      try {
        const parsed = new URL(rawBase);
        if (parsed.username || parsed.password) {
          safeBase = `${parsed.protocol}//${parsed.host}`;
        }
      } catch {
        /* keep control-stripped display string */
      }
    }
    return freezeResult({
      ok: false,
      baseUrl: safeBase,
      error: resolved.error,
      hint: "Ollama host not allowed",
    });
  }
  const baseUrl = resolved.base;
  const rawSignal = safeReadProp<unknown>(opts, "signal");
  const signal =
    rawSignal && typeof rawSignal === "object" && !Array.isArray(rawSignal)
      ? (rawSignal as AbortSignal)
      : undefined;
  if (isSignalAborted(signal)) {
    return freezeResult({
      ok: false,
      baseUrl,
      error: "Ollama probe was canceled.",
      hint: "Canceled",
    });
  }
  const rawFetch = safeReadProp<typeof fetch>(opts, "fetchImpl");
  const fetchImpl = rawFetch ?? getSafeGlobalFetch();
  if (typeof fetchImpl !== "function") {
    return freezeResult({
      ok: false,
      baseUrl,
      error: "Ollama probe could not be sent (fetch is unavailable).",
      hint: "Fetch unavailable",
    });
  }
  const timeoutMs = normalizeProbeTimeoutMs(safeReadProp<unknown>(opts, "timeoutMs"), 1500);
  const reqSignal = createRequestSignal(timeoutMs, signal);
  try {
    const response = await fetchImpl(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: reqSignal.signal,
    });
    safeCancelBody(response);
    if (isSignalAborted(signal)) {
      return freezeResult({
        ok: false,
        baseUrl,
        error: "Ollama probe was canceled.",
        hint: "Canceled",
      });
    }
    const respOk =
      response &&
      typeof response === "object" &&
      !Array.isArray(response) &&
      safeReadProp<boolean>(response, "ok") === true;
    if (!respOk) {
      return freezeResult({
        ok: false,
        baseUrl,
        error: ollamaUnreachableMessage(baseUrl),
        hint: "Ollama not reachable",
      });
    }
    return freezeResult({ ok: true, baseUrl });
  } catch {
    if (isSignalAborted(signal)) {
      return freezeResult({
        ok: false,
        baseUrl,
        error: "Ollama probe was canceled.",
        hint: "Canceled",
      });
    }
    return freezeResult({
      ok: false,
      baseUrl,
      error: ollamaUnreachableMessage(baseUrl),
      hint: "Ollama not reachable",
    });
  } finally {
    reqSignal.cleanup();
  }
}
