import { resolveVoiceApiKey } from "./keys.ts";
import type { CircuitRegistry } from "../integration-resilience.ts";
import { readCappedBody } from "../mcp/http-body.ts";

export const CLIENT_SECRETS_URL = "https://api.x.ai/v1/realtime/client_secrets";

export type ClientSecretResult =
  | { ok: true; value: string; expiresAt: number }
  | { ok: false; error: string; status?: number; retryAfterHeader?: string | null };

export function formatClientSecretHttpError(status: number): string {
  if (status === 401 || status === 403) {
    return `Voice secret was refused (${status}). Check the speech key ACLs, then try Start voice again.`;
  }
  if (status === 429) {
    return "Voice secret rate limit hit (429). Wait a moment, then try Start voice again.";
  }
  if (status >= 500) {
    return `Voice secret service is unavailable (${status}). Try again in a moment.`;
  }
  return `Voice secret service returned ${status}.`;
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
  secretsPath?: string;
  circuits?: CircuitRegistry;
  circuitKey?: string;
  signal?: AbortSignal;
}): Promise<ClientSecretResult> {
  const apiKey = resolveVoiceApiKey(input.env ?? process.env, input.secretsPath);
  if (!apiKey) {
    return {
      ok: false,
      error: "No speech key is configured. Nothing was started.",
    };
  }
  const circuits = input.circuits && input.circuitKey ? input.circuits : null;
  const circuitKey = input.circuitKey ?? "";
  if (circuits) {
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) {
      return { ok: false, error: "Voice realtime session is paused after repeated upstream failures. Nothing was started. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + "." };
    }
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const requestSignal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
  let response: Response;
  try {
    response = await fetchImpl(CLIENT_SECRETS_URL, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      signal: requestSignal,
      body: JSON.stringify({
        expires_after: { seconds: input.expiresSeconds ?? 300 },
      }),
    });
  } catch {
    circuits?.failure(circuitKey, { status: null });
    return { ok: false, error: "Voice secret service did not answer in time." };
  }
  if (!response.ok) {
    if (response.status === 429 || response.status >= 500 || response.status === 408) circuits?.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers.get("retry-after") : null });
    // A non-retryable refusal still means the voice service answered: release any trial lease.
    else circuits?.success(circuitKey);
    return { ok: false, error: formatClientSecretHttpError(response.status), status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get?.("retry-after") ?? null : null };
  }
  let payload: { value?: string; expires_at?: number };
  try {
    let raw: string;
    if (response.body === undefined) raw = JSON.stringify(await response.json());
    else {
      const capped = await readCappedBody(response, 64_000, { signal: requestSignal });
      if (!capped.ok) throw new Error("Voice secret response exceeded the supported size.");
      raw = capped.text;
    }
    payload = JSON.parse(raw) as { value?: string; expires_at?: number };
  } catch (caught) {
    const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
      (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
    if (timedOut) {
      circuits?.failure(circuitKey, { status: null });
      return { ok: false, error: "Voice secret service timed out." };
    }
    // The service answered 2xx; unreadable or oversize bodies are shape defects, not outages.
    circuits?.success(circuitKey);
    return { ok: false, error: caught instanceof Error && caught.message.includes("exceeded the supported size")
      ? "Voice secret service returned an oversized response."
      : "Voice secret service returned a response that could not be read." };
  }
  if (!payload.value) {
    circuits?.success(circuitKey);
    return { ok: false, error: "Voice secret service returned no token." };
  }
  circuits?.success(circuitKey);
  return { ok: true, value: payload.value, expiresAt: payload.expires_at ?? 0 };
}
