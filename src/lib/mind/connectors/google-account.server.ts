import { sharedIntegrationCircuits, type CircuitRegistry } from "../integration-resilience.ts";
/** Verified Google userinfo; no token or unverified JWT claims leave this module. */
export type GoogleIdentity = { email: string | null; subject: string | null };
type FetchLike = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown>; text?: () => Promise<string>; body?: { getReader: () => ReadableStreamDefaultReader<Uint8Array> } | null; headers?: { get(name: string): string | null } }>;
const MAX_GOOGLE_USERINFO_BYTES = 64_000;

async function readGoogleUserinfo(response: Awaited<ReturnType<FetchLike>>): Promise<unknown> {
  const reader = response.body?.getReader();
  const length = Number(response.headers?.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > MAX_GOOGLE_USERINFO_BYTES) {
    if (reader) void reader.cancel().catch(() => undefined);
    throw new Error("Google userinfo response exceeded the size limit.");
  }
  if (!reader) {
    if (!response.text || response.body === undefined) return response.json();
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_GOOGLE_USERINFO_BYTES) throw new Error("Google userinfo response exceeded the size limit.");
    return JSON.parse(text) as unknown;
  }
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_GOOGLE_USERINFO_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Google userinfo response exceeded the size limit.");
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join("")) as unknown;
  } finally { reader.releaseLock(); }
}

export function emailFromGoogleUserinfo(json: unknown): string | null {
  if (!json || typeof json !== "object") return null;
  const email = (json as { email?: unknown }).email;
  return typeof email === "string" && /^[^@\s]+@[^@\s]+$/.test(email) ? email : null;
}

export function identityFromGoogleUserinfo(json: unknown): GoogleIdentity {
  const raw = json && typeof json === "object" ? json as Record<string, unknown> : {};
  return {
    email: emailFromGoogleUserinfo(json),
    subject: typeof raw.sub === "string" && /^[A-Za-z0-9_-]{1,255}$/.test(raw.sub) ? raw.sub : null,
  };
}

export const googleUserinfoCircuitKey = "google:userinfo";

export async function googleAccountIdentity(accessToken: string, fetchImpl: FetchLike = fetch, timeoutMs = 5_000, circuits?: CircuitRegistry | null): Promise<GoogleIdentity | null> {
  if (!accessToken) return null;
  const registry = circuits === undefined ? (fetchImpl === fetch ? sharedIntegrationCircuits : null) : circuits;
  const admitted = registry ? registry.admit(googleUserinfoCircuitKey) : null;
  if (admitted && !admitted.allowed) return null;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let timeoutReported = false;
  const reportTimeout = () => {
    if (!timedOut || timeoutReported) return;
    timeoutReported = true;
    registry?.failure(googleUserinfoCircuitKey, { status: null });
  };
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => { timedOut = true; controller.abort(); resolve(null); }, timeoutMs);
  });
  const lookup = async () => {
    try {
      const response = await fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
        redirect: "error",
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok || controller.signal.aborted) {
        const status = response.status ?? null;
        if (controller.signal.aborted) {
          // Our own deadline fired: an upstream timeout is an outage, so record it
          // instead of leaving the half-open trial lease held after cooldown.
          reportTimeout();
        } else if (registry) {
          if (status === 429 || (status !== null && status >= 500) || status === 408) registry.failure(googleUserinfoCircuitKey, { status, retryAfterHeader: status === 429 ? response.headers?.get("retry-after") ?? null : null });
          // A non-retryable refusal (401/403) still means Google answered: release any trial lease.
          else if (status !== null) registry.success(googleUserinfoCircuitKey);
        }
        return null;
      }
      let payload: unknown = null;
      try {
        payload = await readGoogleUserinfo(response);
      } catch (caught) {
        // Keep an explicit body TimeoutError distinct from ordinary malformed
        // 2xx JSON; some transports surface the reader timeout before the local
        // deadline signal itself has fired.
        if (caught instanceof Error && caught.name === "TimeoutError") {
          timedOut = true;
          reportTimeout();
          return null;
        }
      }
      const identity = identityFromGoogleUserinfo(payload);
      if (controller.signal.aborted) {
        reportTimeout();
        return null;
      }
      if (!identity.email && !identity.subject) {
        // Google answered 2xx; an identity-less body is not a transport outage.
        registry?.success(googleUserinfoCircuitKey);
        return null;
      }
      registry?.success(googleUserinfoCircuitKey);
      return identity;
    } catch {
      if (controller.signal.aborted) reportTimeout();
      else registry?.failure(googleUserinfoCircuitKey, { status: null });
      return null;
    }
  };
  try {
    const result = await Promise.race([lookup(), deadline]);
    // The deadline promise resolves first and the lookup may still be pending:
    // record the timeout once here so the lease cannot stay held.
    reportTimeout();
    return result;
  } finally { clearTimeout(timer); }
}

export async function googleAccountEmail(accessToken: string, fetchImpl: FetchLike = fetch, circuits?: CircuitRegistry | null): Promise<string | null> {
  return (await googleAccountIdentity(accessToken, fetchImpl, 5_000, circuits))?.email ?? null;
}
