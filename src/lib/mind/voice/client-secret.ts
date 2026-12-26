import { resolveVoiceApiKey } from "./keys.ts";
import { stripControlChars } from "./limits.ts";
import { createRequestSignal } from "./request-signal.ts";

export const CLIENT_SECRETS_URL = "https://api.x.ai/v1/realtime/client_secrets";
const DEFAULT_EXPIRES_SECONDS = 300;
const MIN_EXPIRES_SECONDS = 10;
const MAX_EXPIRES_SECONDS = 3600;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 120_000;
export const MAX_CLIENT_SECRET_API_KEY_CHARS = 4_096;
export const MAX_CLIENT_SECRET_CHARS = 4_096;
const INVALID_HEADER_KEY_RE = /[\u0000-\u0020\u007F-\uFFFF]/;
const INVALID_WS_TOKEN_RE = /[\u0000-\u001F\u007F-\uFFFF\s,]/;

export type ClientSecretResult =
  | { ok: true; value: string; expiresAt: number }
  | { ok: false; error: string };

function safeReadProp<T>(obj: unknown, key: string): T | undefined {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return safeReadProp<boolean>(signal, "aborted") === true;
}

function freezeResult<T extends ClientSecretResult>(result: T): T {
  return Object.freeze(result);
}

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
    const body = safeReadProp<ReadableStream<Uint8Array> | null>(response, "body");
    const cancel = safeReadProp<() => unknown>(body, "cancel");
    if (typeof cancel === "function") {
      void Promise.resolve(cancel.call(body)).catch(() => undefined);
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
  const opts = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const signal = safeReadProp<AbortSignal>(opts, "signal");
  if (isSignalAborted(signal)) {
    return freezeResult({ ok: false, error: "Voice start canceled." });
  }
  const rawEnv = safeReadProp<unknown>(opts, "env");
  const env =
    rawEnv && typeof rawEnv === "object" && !Array.isArray(rawEnv)
      ? (rawEnv as Record<string, string | undefined>)
      : typeof process !== "undefined" && process && typeof process.env === "object"
        ? process.env
        : {};
  const secretsPath = safeReadProp<string>(opts, "secretsPath");
  const apiKey = resolveVoiceApiKey(env, secretsPath);
  if (!apiKey || apiKey.length > MAX_CLIENT_SECRET_API_KEY_CHARS || INVALID_HEADER_KEY_RE.test(apiKey)) {
    return freezeResult({
      ok: false,
      error: "No speech key is configured. The chat key is not used for voice. Nothing was started.",
    });
  }
  const customFetch = safeReadProp<unknown>(opts, "fetchImpl");
  const globalFetch = safeReadProp<unknown>(globalThis, "fetch");
  const fetchImpl =
    typeof customFetch === "function"
      ? (customFetch as typeof fetch)
      : customFetch === undefined && typeof globalFetch === "function"
        ? (globalFetch as typeof fetch)
        : undefined;
  if (typeof fetchImpl !== "function") {
    return freezeResult({ ok: false, error: "Voice secret service is unavailable in this environment." });
  }
  const expiresSeconds = normalizeExpiresSeconds(safeReadProp<number>(opts, "expiresSeconds"));
  const timeoutMs = normalizeTimeoutMs(safeReadProp<number>(opts, "timeoutMs"));
  const reqSignal = createRequestSignal(timeoutMs, signal);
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
      if (isSignalAborted(signal)) {
        return freezeResult({ ok: false, error: "Voice start canceled." });
      }
      return freezeResult({ ok: false, error: "Voice secret service did not answer in time." });
    }
    if (!response || typeof response !== "object" || Array.isArray(response)) {
      if (isSignalAborted(signal)) {
        return freezeResult({ ok: false, error: "Voice start canceled." });
      }
      return freezeResult({ ok: false, error: "Voice secret service returned a response that could not be read." });
    }
    if (isSignalAborted(signal)) {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: "Voice start canceled." });
    }
    let responseOk: unknown;
    let responseStatus: unknown;
    try {
      responseOk = response.ok;
      responseStatus = response.status;
    } catch {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: "Voice secret service returned a response that could not be read." });
    }
    if (responseOk !== true) {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: formatClientSecretHttpError(responseStatus as number) });
    }
    let payload: unknown;
    try {
      const jsonFn = response.json;
      if (typeof jsonFn !== "function") {
        safeCancelBody(response);
        return freezeResult({ ok: false, error: "Voice secret service returned a response that could not be read." });
      }
      payload = await jsonFn.call(response);
    } catch {
      if (isSignalAborted(signal)) {
        safeCancelBody(response);
        return freezeResult({ ok: false, error: "Voice start canceled." });
      }
      return freezeResult({ ok: false, error: "Voice secret service returned a response that could not be read." });
    }
    if (isSignalAborted(signal)) {
      return freezeResult({ ok: false, error: "Voice start canceled." });
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return freezeResult({ ok: false, error: "Voice secret service returned a response that could not be read." });
    }
    const rawValue = safeReadProp<unknown>(payload, "value");
    const value =
      typeof rawValue === "string" && rawValue.length <= MAX_CLIENT_SECRET_CHARS
        ? stripControlChars(rawValue).trim()
        : "";
    if (!value || value.length > MAX_CLIENT_SECRET_CHARS || INVALID_WS_TOKEN_RE.test(value)) {
      return freezeResult({ ok: false, error: "Voice secret service returned no token." });
    }
    const rawExpiresAt = safeReadProp<unknown>(payload, "expires_at");
    const expiresAt =
      typeof rawExpiresAt === "number" && Number.isFinite(rawExpiresAt) && rawExpiresAt > 0
        ? rawExpiresAt
        : 0;
    return freezeResult({ ok: true, value, expiresAt });
  } finally {
    reqSignal.cleanup();
  }
}
