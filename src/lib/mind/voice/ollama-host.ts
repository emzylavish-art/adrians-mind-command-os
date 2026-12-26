/** Restrict Ollama base URLs to loopback unless explicitly allowed. */

export const OLLAMA_BASE_REJECTED =
  "The Ollama host is not allowed. Orchestrator only contacts localhost (127.0.0.1 / ::1) unless MIND_OLLAMA_ALLOW_REMOTE is enabled. Nothing was sent.";

export const MAX_OLLAMA_BASE_URL_CHARS = 2_048;
export const MAX_OLLAMA_HOSTNAME_CHARS = 255;
export const MAX_OLLAMA_ENV_FLAG_CHARS = 64;

const URL_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export type SafeOllamaBaseResult =
  | { ok: true; base: string }
  | { ok: false; error: string };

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

function freezeResult<T extends SafeOllamaBaseResult>(result: T): T {
  return Object.freeze(result);
}

export function isLoopbackHostname(hostname: string): boolean {
  if (typeof hostname !== "string" || hostname.length > MAX_OLLAMA_HOSTNAME_CHARS) return false;
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/**
 * Returns a normalized http(s) base URL, or an error when unsafe.
 * Default policy: only loopback. Set allowRemote true (e.g. MIND_OLLAMA_ALLOW_REMOTE=1) to permit other hosts.
 */
export function resolveSafeOllamaBase(
  raw: string | null | undefined,
  options?: { allowRemote?: boolean; fallback?: string } | null,
): SafeOllamaBaseResult {
  const safeOptions = options && typeof options === "object" && !Array.isArray(options) ? options : null;
  const allowRemote = safeReadProp<unknown>(safeOptions, "allowRemote") === true;
  const rawFallback = safeReadProp<unknown>(safeOptions, "fallback");
  let fallback = "http://127.0.0.1:11434";
  if (typeof rawFallback === "string") {
    if (rawFallback.length > MAX_OLLAMA_BASE_URL_CHARS || URL_CONTROL_RE.test(rawFallback)) {
      return freezeResult({ ok: false, error: OLLAMA_BASE_REJECTED });
    }
    const trimmedFallback = rawFallback.trim();
    if (trimmedFallback) fallback = trimmedFallback;
  }

  let candidate: string;
  if (raw === undefined || raw === null) {
    candidate = fallback;
  } else if (typeof raw !== "string") {
    return freezeResult({ ok: false, error: OLLAMA_BASE_REJECTED });
  } else {
    if (raw.length > MAX_OLLAMA_BASE_URL_CHARS || URL_CONTROL_RE.test(raw)) {
      return freezeResult({ ok: false, error: OLLAMA_BASE_REJECTED });
    }
    const trimmed = raw.trim();
    candidate = trimmed || fallback;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return freezeResult({ ok: false, error: OLLAMA_BASE_REJECTED });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return freezeResult({ ok: false, error: OLLAMA_BASE_REJECTED });
  }
  if (url.username || url.password) {
    return freezeResult({ ok: false, error: OLLAMA_BASE_REJECTED });
  }
  if (!allowRemote && !isLoopbackHostname(url.hostname)) {
    return freezeResult({ ok: false, error: OLLAMA_BASE_REJECTED });
  }
  // Strip path/query/hash — conductor appends /api/chat|/api/tags
  const base = `${url.protocol}//${url.host}`;
  return freezeResult({ ok: true, base });
}

export function ollamaAllowRemoteFromEnv(
  env?: Record<string, string | undefined>,
): boolean {
  const safeEnv = env === undefined ? getSafeProcessEnv() : env;
  if (!safeEnv || typeof safeEnv !== "object" || Array.isArray(safeEnv)) return false;
  const raw = safeReadProp<unknown>(safeEnv, "MIND_OLLAMA_ALLOW_REMOTE");
  if (typeof raw !== "string" || raw.length > MAX_OLLAMA_ENV_FLAG_CHARS) return false;
  const v = raw.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}
