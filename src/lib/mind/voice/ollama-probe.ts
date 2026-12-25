import { stripControlChars } from "./limits.ts";
import { DEFAULT_OLLAMA_BASE, ollamaUnreachableMessage } from "./ollama-conductor.ts";
import { ollamaAllowRemoteFromEnv, resolveSafeOllamaBase } from "./ollama-host.ts";
import { createRequestSignal } from "./request-signal.ts";

export type OllamaProbeResult =
  | { ok: true; baseUrl: string }
  | { ok: false; baseUrl: string; error: string; hint: string };

const MAX_PROBE_TIMEOUT_MS = 30_000;

function normalizeProbeTimeoutMs(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(1, Math.min(MAX_PROBE_TIMEOUT_MS, Math.trunc(raw)));
}

function safeCancelBody(response: Response | null | undefined): void {
  try {
    const cancel = response?.body?.cancel;
    if (typeof cancel === "function") {
      void Promise.resolve(cancel.call(response.body)).catch(() => undefined);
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
  const opts = options && typeof options === "object" ? options : {};
  const env = opts.env ?? (typeof process !== "undefined" ? process.env : undefined);
  const allowRemote = opts.allowRemote ?? ollamaAllowRemoteFromEnv(env);
  const resolved = resolveSafeOllamaBase(opts.baseUrl, {
    allowRemote,
    fallback: DEFAULT_OLLAMA_BASE,
  });
  if (!resolved.ok) {
    const rawBase = typeof opts.baseUrl === "string" ? stripControlChars(opts.baseUrl).replace(/[\r\n\t]+/g, "").trim() : "";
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
    return {
      ok: false,
      baseUrl: safeBase,
      error: resolved.error,
      hint: "Ollama host not allowed",
    };
  }
  const baseUrl = resolved.base;
  if (opts.signal?.aborted) {
    return {
      ok: false,
      baseUrl,
      error: "Ollama probe was canceled.",
      hint: "Canceled",
    };
  }
  const fetchImpl = opts.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      baseUrl,
      error: "Ollama probe could not be sent (fetch is unavailable).",
      hint: "Fetch unavailable",
    };
  }
  const timeoutMs = normalizeProbeTimeoutMs(opts.timeoutMs, 1500);
  const reqSignal = createRequestSignal(timeoutMs, opts.signal);
  try {
    const response = await fetchImpl(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: reqSignal.signal,
    });
    safeCancelBody(response);
    if (opts.signal?.aborted) {
      return {
        ok: false,
        baseUrl,
        error: "Ollama probe was canceled.",
        hint: "Canceled",
      };
    }
    if (!response || typeof response !== "object" || !response.ok) {
      return {
        ok: false,
        baseUrl,
        error: ollamaUnreachableMessage(baseUrl),
        hint: "Ollama not reachable",
      };
    }
    return { ok: true, baseUrl };
  } catch {
    if (opts.signal?.aborted) {
      return {
        ok: false,
        baseUrl,
        error: "Ollama probe was canceled.",
        hint: "Canceled",
      };
    }
    return {
      ok: false,
      baseUrl,
      error: ollamaUnreachableMessage(baseUrl),
      hint: "Ollama not reachable",
    };
  } finally {
    reqSignal.cleanup();
  }
}
