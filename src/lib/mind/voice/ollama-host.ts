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
  options: { allowRemote?: boolean; fallback?: string } = {},
): { ok: true; base: string } | { ok: false; error: string } {
  const fallback =
    typeof options.fallback === "string" && options.fallback.trim()
      ? options.fallback.trim()
      : "http://127.0.0.1:11434";
  let candidate: string;
  if (raw === undefined || raw === null) {
    candidate = fallback;
  } else if (typeof raw !== "string") {
    return { ok: false, error: OLLAMA_BASE_REJECTED };
  } else {
    const trimmed = raw.trim();
    candidate = trimmed || fallback;
  }
  if (URL_CONTROL_RE.test(candidate)) {
    return { ok: false, error: OLLAMA_BASE_REJECTED };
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
  if (!options.allowRemote && !isLoopbackHostname(url.hostname)) {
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
  const raw = env.MIND_OLLAMA_ALLOW_REMOTE;
  if (typeof raw !== "string") return false;
  const v = raw.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}
