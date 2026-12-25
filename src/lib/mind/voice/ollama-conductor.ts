import { clampOllamaTranscript, stripControlChars } from "./limits.ts";
import { ollamaAllowRemoteFromEnv, resolveSafeOllamaBase } from "./ollama-host.ts";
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

const MAX_TIMEOUT_MS = 120_000;

/** @deprecated Prefer ollamaUnreachableMessage(base) so the URL is always concrete. */
export const OLLAMA_UNREACHABLE =
  "Orchestrator needs Ollama running locally; not reachable at http://127.0.0.1:11434. Switch Voice mode to Direct, or start Ollama and try again.";

export function ollamaUnreachableMessage(baseUrl: string = DEFAULT_OLLAMA_BASE): string {
  const cleaned =
    typeof baseUrl === "string"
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
  if (typeof raw !== "string") return DEFAULT_OLLAMA_MODEL;
  const cleaned = stripControlChars(raw).replace(/[\r\n\t]+/g, " ").trim();
  return cleaned || DEFAULT_OLLAMA_MODEL;
}

function normalizeTimeoutMs(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(1, Math.min(MAX_TIMEOUT_MS, Math.trunc(raw)));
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

function resolveBase(config: OllamaConductorConfig) {
  const env = config.env ?? (typeof process !== "undefined" ? process.env : undefined);
  const allowRemote = config.allowRemote ?? ollamaAllowRemoteFromEnv(env);
  return resolveSafeOllamaBase(config.baseUrl, { allowRemote, fallback: DEFAULT_OLLAMA_BASE });
}

export async function runOllamaConductor(
  transcript: string,
  config: OllamaConductorConfig = {},
): Promise<OllamaConductorResult> {
  const cfg: OllamaConductorConfig = config && typeof config === "object" ? config : {};
  if (cfg.signal?.aborted) {
    return { ok: false, error: "Orchestrator request was canceled.", unreachable: false };
  }
  const text = clampOllamaTranscript(transcript);
  if (!text) return { ok: false, error: "Nothing to conduct.", unreachable: false };
  const resolved = resolveBase(cfg);
  if (!resolved.ok) return { ok: false, error: resolved.error, unreachable: false };
  const model = normalizeModel(cfg.model);
  const fetchImpl = cfg.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "Orchestrator request could not be sent (fetch is unavailable).", unreachable: false };
  }
  const timeoutMs = normalizeTimeoutMs(cfg.timeoutMs, 20_000);
  const base = resolved.base;
  const reqSignal = createRequestSignal(timeoutMs, cfg.signal);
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
      if (cfg.signal?.aborted) {
        return { ok: false, error: "Orchestrator request was canceled.", unreachable: false };
      }
      return { ok: false, error: ollamaUnreachableMessage(base), unreachable: true };
    }
    if (cfg.signal?.aborted) {
      safeCancelBody(response);
      return { ok: false, error: "Orchestrator request was canceled.", unreachable: false };
    }
    if (!response || typeof response !== "object") {
      return { ok: false, error: ollamaUnreachableMessage(base), unreachable: true };
    }
    if (!response.ok) {
      safeCancelBody(response);
      const status = typeof response.status === "number" && Number.isFinite(response.status) ? response.status : 0;
      return {
        ok: false,
        error: `Ollama returned ${status} at ${base}. Orchestrator did not complete. Switch Voice mode to Direct, or fix Ollama and try again.`,
        unreachable: status === 0 || status >= 500,
      };
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      if (cfg.signal?.aborted) {
        safeCancelBody(response);
        return { ok: false, error: "Orchestrator request was canceled.", unreachable: false };
      }
      return { ok: false, error: "Ollama returned a response that could not be read.", unreachable: false };
    }
    if (cfg.signal?.aborted) {
      return { ok: false, error: "Orchestrator request was canceled.", unreachable: false };
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, error: "Ollama returned a response that could not be read.", unreachable: false };
    }
    const record = payload as { message?: unknown; model?: unknown };
    const message =
      record.message && typeof record.message === "object" && !Array.isArray(record.message)
        ? (record.message as { content?: unknown })
        : null;
    const rawContent = message && typeof message.content === "string" ? message.content : "";
    const reply = stripControlChars(rawContent).trim();
    if (!reply) return { ok: false, error: "Ollama returned an empty reply.", unreachable: false };
    const responseModel =
      typeof record.model === "string" && stripControlChars(record.model).trim()
        ? stripControlChars(record.model).replace(/[\r\n\t]+/g, " ").trim()
        : model;
    return { ok: true, text: reply, model: responseModel };
  } finally {
    reqSignal.cleanup();
  }
}

/** Lightweight reachability check (GET /api/tags). Does not spend a chat turn. */
export async function probeOllamaConductor(
  config: OllamaConductorConfig = {},
): Promise<OllamaConductorResult> {
  const cfg: OllamaConductorConfig = config && typeof config === "object" ? config : {};
  if (cfg.signal?.aborted) {
    return { ok: false, error: "Orchestrator probe was canceled.", unreachable: false };
  }
  const resolved = resolveBase(cfg);
  if (!resolved.ok) return { ok: false, error: resolved.error, unreachable: false };
  const fetchImpl = cfg.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "Orchestrator probe could not be sent (fetch is unavailable).", unreachable: false };
  }
  const timeoutMs = normalizeTimeoutMs(cfg.timeoutMs, 3_000);
  const base = resolved.base;
  const reqSignal = createRequestSignal(timeoutMs, cfg.signal);
  try {
    const response = await fetchImpl(`${base}/api/tags`, {
      method: "GET",
      signal: reqSignal.signal,
    });
    safeCancelBody(response);
    if (cfg.signal?.aborted) {
      return { ok: false, error: "Orchestrator probe was canceled.", unreachable: false };
    }
    if (!response || typeof response !== "object" || !response.ok) {
      return { ok: false, error: ollamaUnreachableMessage(base), unreachable: true };
    }
    return { ok: true, text: "ok", model: normalizeModel(cfg.model) };
  } catch {
    if (cfg.signal?.aborted) {
      return { ok: false, error: "Orchestrator probe was canceled.", unreachable: false };
    }
    return { ok: false, error: ollamaUnreachableMessage(base), unreachable: true };
  } finally {
    reqSignal.cleanup();
  }
}
