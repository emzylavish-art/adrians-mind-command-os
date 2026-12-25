/** Restrict Ollama base URLs to loopback unless explicitly allowed. */

export const OLLAMA_BASE_REJECTED =
  "The Ollama host is not allowed. Orchestrator only contacts localhost (127.0.0.1 / ::1) unless MIND_OLLAMA_ALLOW_REMOTE is enabled. Nothing was sent.";

const URL_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export function isLoopbackHostname(hostname: string): boolean {
  if (typeof hostname !== "string") return false;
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
): { ok: true; base: string } | { ok: false; error: string } {
  const safeOptions = options && typeof options === "object" ? options : {};
  const allowRemote = safeOptions.allowRemote === true;
  let fallback = "http://127.0.0.1:11434";
  if (typeof safeOptions.fallback === "string") {
    if (URL_CONTROL_RE.test(safeOptions.fallback)) {
      return { ok: false, error: OLLAMA_BASE_REJECTED };
    }
    const trimmedFallback = safeOptions.fallback.trim();
    if (trimmedFallback) fallback = trimmedFallback;
  }

  let candidate: string;
  if (raw === undefined || raw === null) {
    candidate = fallback;
  } else if (typeof raw !== "string") {
    return { ok: false, error: OLLAMA_BASE_REJECTED };
  } else {
    if (URL_CONTROL_RE.test(raw)) {
      return { ok: false, error: OLLAMA_BASE_REJECTED };
    }
    const trimmed = raw.trim();
    candidate = trimmed || fallback;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, error: OLLAMA_BASE_REJECTED };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: OLLAMA_BASE_REJECTED };
  }
  if (url.username || url.password) {
    return { ok: false, error: OLLAMA_BASE_REJECTED };
  }
  if (!allowRemote && !isLoopbackHostname(url.hostname)) {
    return { ok: false, error: OLLAMA_BASE_REJECTED };
  }
  // Strip path/query/hash — conductor appends /api/chat|/api/tags
  const base = `${url.protocol}//${url.host}`;
  return { ok: true, base };
}

export function ollamaAllowRemoteFromEnv(
  env: Record<string, string | undefined> | undefined = typeof process !== "undefined" ? process.env : undefined,
): boolean {
  if (!env || typeof env !== "object") return false;
  let raw: unknown;
  try {
    raw = env.MIND_OLLAMA_ALLOW_REMOTE;
  } catch {
    return false;
  }
  if (typeof raw !== "string") return false;
  const v = raw.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}
