import { resolveVoiceApiKey } from "./keys.ts";
import { stripControlChars } from "./limits.ts";
import { createRequestSignal } from "./request-signal.ts";

export const CLIENT_SECRETS_URL = "https://api.x.ai/v1/realtime/client_secrets";
const DEFAULT_EXPIRES_SECONDS = 300;
const MIN_EXPIRES_SECONDS = 10;
const MAX_EXPIRES_SECONDS = 3600;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 120_000;
const INVALID_HEADER_KEY_RE = /[\u0000-\u0020\u007F-\uFFFF]/;
const INVALID_WS_TOKEN_RE = /[\u0000-\u001F\u007F-\uFFFF\s,]/;

export type ClientSecretResult =
  | { ok: true; value: string; expiresAt: number }
  | { ok: false; error: string };

export function formatClientSecretHttpError(status: number): string {
  if (typeof status !== "number" || !Number.isFinite(status) || status < 100 || status > 599) {
    return "Voice secret service returned an unexpected status.";
  }
  const code = Math.trunc(status);
  if (code === 401 || code === 403) {
    return `Voice secret was refused (${code}). Check the speech key ACLs, then try Start voice again.`;
  }
  if (code === 429) {
    return "Voice secret rate limit hit (429). Wait a moment, then try Start voice again.";
  }
  if (code >= 500) {
    return `Voice secret service is unavailable (${code}). Try again in a moment.`;
  }
  return `Voice secret service returned ${code}.`;
}

function normalizeExpiresSeconds(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_EXPIRES_SECONDS;
  }
  return Math.min(MAX_EXPIRES_SECONDS, Math.max(MIN_EXPIRES_SECONDS, Math.floor(raw)));
}

function normalizeTimeoutMs(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_TIMEOUT_MS;
  }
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

/**
 * Mint an ephemeral realtime client secret using the server voice key.
 * The returned value is short-lived and safe to hand to the browser.
 * Body matches docs: expires_after only (no session field).
 */
export async function mintRealtimeClientSecret(input: {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  expiresSeconds?: number;
  timeoutMs?: number;
  secretsPath?: string;
  signal?: AbortSignal;
}): Promise<ClientSecretResult> {
  const opts = input && typeof input === "object" ? input : {};
  if (opts.signal?.aborted) {
    return { ok: false, error: "Voice start canceled." };
  }
  const apiKey = resolveVoiceApiKey(opts.env ?? process.env, opts.secretsPath);
  if (!apiKey || INVALID_HEADER_KEY_RE.test(apiKey)) {
    return {
      ok: false,
      error: "No speech key is configured. The chat key is not used for voice. Nothing was started.",
    };
  }
  const fetchImpl = opts.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "Voice secret service is unavailable in this environment." };
  }
  const expiresSeconds = normalizeExpiresSeconds(opts.expiresSeconds);
  const timeoutMs = normalizeTimeoutMs(opts.timeoutMs);
  const reqSignal = createRequestSignal(timeoutMs, opts.signal);
  try {
    let response: Response;
    try {
      response = await fetchImpl(CLIENT_SECRETS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        signal: reqSignal.signal,
        body: JSON.stringify({
          expires_after: { seconds: expiresSeconds },
        }),
      });
    } catch {
      if (opts.signal?.aborted) {
        return { ok: false, error: "Voice start canceled." };
      }
      return { ok: false, error: "Voice secret service did not answer in time." };
    }
    if (!response || typeof response !== "object") {
      if (opts.signal?.aborted) {
        return { ok: false, error: "Voice start canceled." };
      }
      return { ok: false, error: "Voice secret service returned a response that could not be read." };
    }
    if (opts.signal?.aborted) {
      safeCancelBody(response);
      return { ok: false, error: "Voice start canceled." };
    }
    if (!response.ok) {
      safeCancelBody(response);
      return { ok: false, error: formatClientSecretHttpError(response.status) };
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      if (opts.signal?.aborted) {
        safeCancelBody(response);
        return { ok: false, error: "Voice start canceled." };
      }
      return { ok: false, error: "Voice secret service returned a response that could not be read." };
    }
    if (opts.signal?.aborted) {
      return { ok: false, error: "Voice start canceled." };
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, error: "Voice secret service returned a response that could not be read." };
    }
    const record = payload as { value?: unknown; expires_at?: unknown };
    const value = typeof record.value === "string" ? stripControlChars(record.value).trim() : "";
    if (!value || INVALID_WS_TOKEN_RE.test(value)) {
      return { ok: false, error: "Voice secret service returned no token." };
    }
    const expiresAt =
      typeof record.expires_at === "number" && Number.isFinite(record.expires_at) && record.expires_at > 0
        ? record.expires_at
        : 0;
    return { ok: true, value, expiresAt };
  } finally {
    reqSignal.cleanup();
  }
}
