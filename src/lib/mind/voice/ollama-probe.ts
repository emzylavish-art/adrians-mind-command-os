import { stripControlChars } from "./limits.ts";
import { DEFAULT_OLLAMA_BASE, ollamaUnreachableMessage } from "./ollama-conductor.ts";
import { ollamaAllowRemoteFromEnv, resolveSafeOllamaBase } from "./ollama-host.ts";

export type OllamaProbeResult =
  | { ok: true; baseUrl: string }
  | { ok: false; baseUrl: string; error: string; hint: string };

const MAX_PROBE_TIMEOUT_MS = 30_000;

function normalizeProbeTimeoutMs(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(1, Math.min(MAX_PROBE_TIMEOUT_MS, Math.trunc(raw)));
}

/** Short reachability check for Orchestrator mode (GET /api/tags). */
export async function probeOllama(options?: {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  allowRemote?: boolean;
  env?: Record<string, string | undefined>;
}): Promise<OllamaProbeResult> {
  const env = options?.env ?? (typeof process !== "undefined" ? process.env : undefined);
  const allowRemote = options?.allowRemote ?? ollamaAllowRemoteFromEnv(env);
  const resolved = resolveSafeOllamaBase(options?.baseUrl, {
    allowRemote,
    fallback: DEFAULT_OLLAMA_BASE,
  });
  if (!resolved.ok) {
    const rawBase = typeof options?.baseUrl === "string" ? stripControlChars(options.baseUrl).replace(/[\r\n\t]+/g, "").trim() : "";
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
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = normalizeProbeTimeoutMs(options?.timeoutMs, 1500);
  try {
    const response = await fetchImpl(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    void response.body?.cancel?.().catch(() => undefined);
    if (!response.ok) {
      return {
        ok: false,
        baseUrl,
        error: ollamaUnreachableMessage(baseUrl),
        hint: "Ollama not reachable",
      };
    }
    return { ok: true, baseUrl };
  } catch {
    return {
      ok: false,
      baseUrl,
      error: ollamaUnreachableMessage(baseUrl),
      hint: "Ollama not reachable",
    };
  }
}
