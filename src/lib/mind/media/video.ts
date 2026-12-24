import { dispatchContext, reserveDispatchAttempt, settleDispatchResult, type ReserveDispatch, type SettleDispatch } from "../dispatch-attempt.ts";
import { resolveVideoApiKey } from "./xai-key.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "../integration-resilience.ts";
import { readCappedBody } from "../mcp/http-body.ts";

/** Owner-scoped key helper; process fallback when no owner is supplied. */
export const VIDEO_CIRCUIT_KEY = "media:video";
export const videoCircuitKey = (ownerId?: string) => ownerId ? "owner:" + ownerId + ":media:video" : VIDEO_CIRCUIT_KEY;
import { VIDEO_MODEL, normalizeVideoPrompt, validateVideoSettings, type VideoSettings } from "./video-settings.ts";
export { VIDEO_MODEL, normalizeVideoPrompt, clampVideoDuration, validateVideoSettings } from "./video-settings.ts";
export type { VideoSettings } from "./video-settings.ts";

const VIDEO_START_URL = "https://api.x.ai/v1/videos/generations";
const MAX_VIDEO_JSON_BYTES = 256_000;
const REQUEST_ID = /^[A-Za-z0-9-]{8,80}$/;

export type VideoStartResult =
  | { ok: true; requestId: string; model: string; state: "pending" }
  | { ok: false; error: string; status: number; dispatched?: boolean; approvalId?: string };

export type VideoStatusResult =
  | { ok: true; state: "pending" | "done"; url?: string; model?: string }
  | { ok: false; error: string; status: number; state?: "failed" };

function publicError(value: string): string {
  return value.replace(/xai-[A-Za-z0-9_-]+/g, "[key]").replace(/\s+/g, " ").trim().slice(0, 240);
}

function errorMessage(body: unknown, status: number, fallback: string): string {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const err = record.error;
  const raw =
    typeof err === "string"
      ? err
      : err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string"
        ? String((err as { message: string }).message)
        : fallback;
  return publicError(raw || `Video generation failed (HTTP ${status}).`);
}

async function readVideoJson(response: Response, signal?: AbortSignal): Promise<{ ok: true; body: unknown } | { ok: false }> {
  // Compatibility for test transports that expose json() but no Fetch body stream.
  if (response.body === undefined) return { ok: true, body: await response.json() };
  const capped = await readCappedBody(response, MAX_VIDEO_JSON_BYTES, { signal });
  return capped.ok ? { ok: true, body: JSON.parse(capped.text) as unknown } : { ok: false };
}

export async function startOwnerVideo(
  input: { prompt: string; duration?: number; aspectRatio?: VideoSettings["aspectRatio"]; resolution?: VideoSettings["resolution"] },
  options: { fetchImpl?: typeof fetch; apiKey?: string; ownerId?: string; operationId?: string; taskId?: string; projectId?: string; reserve?: ReserveDispatch; settle?: SettleDispatch; circuits?: CircuitRegistry | null; signal?: AbortSignal } = {},
): Promise<VideoStartResult> {
  const normalized = normalizeVideoPrompt(input.prompt);
  if (!normalized.ok) return { ok: false, error: normalized.error, status: 400, dispatched: false };
  const validated = validateVideoSettings(input);
  if (!validated.ok) return { ok: false, error: validated.error, status: 400, dispatched: false };
  const apiKey = options.apiKey ?? resolveVideoApiKey();
  if (!apiKey) return { ok: false, error: "Video generation is not configured on the server.", status: 503, dispatched: false };
  // Injected fetchImpl without a registry (tests) stays exempt; production uses the shared breaker.
  const circuits = options.circuits === undefined
    ? (options.fetchImpl ? null : sharedIntegrationCircuits)
    : options.circuits;
  const circuitKey = videoCircuitKey(options.ownerId);
  const admitted = circuits ? circuits.admit(circuitKey) : null;
  if (admitted && !admitted.allowed) {
    return { ok: false, error: "Video generation is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".", status: 503, dispatched: false };
  }
  const context = dispatchContext({ operationId: options.operationId, taskId: options.taskId, projectId: options.projectId, provider: "xai", model: VIDEO_MODEL, stage: "video-start", args: { prompt: normalized.prompt, ...validated.settings }, textOnly: false });
  let reserved: Awaited<ReturnType<typeof reserveDispatchAttempt>>;
  try {
    reserved = options.ownerId ? await reserveDispatchAttempt(options.ownerId, context, options.reserve) : { ok: true as const, reservationId: undefined };
  } catch {
    // The pre-dispatch budget guard failed locally: nothing reached the video
    // service, so release any half-open trial lease instead of holding it.
    circuits?.success(circuitKey);
    return { ok: false, error: "The video budget could not be verified. The video service was not contacted.", status: 503, dispatched: false };
  }
  if (!reserved.ok) {
    // A pre-dispatch reservation refusal never reached the video service: release the trial lease.
    circuits?.success(circuitKey);
    return { ok: false, error: reserved.error, status: reserved.status, approvalId: reserved.approvalId, dispatched: false };
  }
  let completed = false;
  let providerRequestId: string | null = null;
  try {
  const fetchImpl = options.fetchImpl ?? fetch;
  const requestSignal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
  let response: Response;
  try {
    response = await fetchImpl(VIDEO_START_URL, {
      method: "POST",
      redirect: "error",
      signal: requestSignal,
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: VIDEO_MODEL,
        prompt: normalized.prompt,
        duration: validated.settings.duration,
        aspect_ratio: validated.settings.aspectRatio,
        resolution: validated.settings.resolution,
      }),
    });
  } catch {
    circuits?.failure(circuitKey, { status: null });
    return { ok: false, error: "Could not reach the video service.", status: 502 };
  }
  providerRequestId = response.headers.get("x-request-id");
  let body: unknown;
  try {
    const parsed = await readVideoJson(response, requestSignal);
    if (!parsed.ok) {
      if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
      else circuits?.success(circuitKey);
      return { ok: false, error: response.ok ? "Video generation returned a response that exceeded the size limit." : errorMessage(null, response.status, "Video generation did not start."), status: response.ok ? 502 : response.status };
    }
    body = parsed.body;
  } catch (caught) {
    const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
      (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
    if (timedOut) {
      circuits?.failure(circuitKey, { status: null });
      return { ok: false, error: "The video generation request timed out. Nothing was started.", status: 504 };
    }
    // The status line arrived: settle on it. A 2xx or non-retryable 4xx with an
    // unreadable body is a live answer; only 408/429/5xx are an outage.
    if (circuits) {
      if (response.status === 429 || response.status >= 500 || response.status === 408) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
      else circuits.success(circuitKey);
    }
    return { ok: false, error: "Video generation returned a response that could not be read.", status: response.status || 502 };
  }
  if (!response.ok) {
    if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") : null });
    else if (circuits) circuits.success(circuitKey);
    return { ok: false, error: errorMessage(body, response.status, "Video generation did not start."), status: response.status };
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const requestId = typeof record.request_id === "string" ? record.request_id : "";
  if (!REQUEST_ID.test(requestId)) {
    // The endpoint answered 2xx; a missing request id is not a transport outage.
    circuits?.success(circuitKey);
    return { ok: false, error: "Video generation did not return a request.", status: 502 };
  }
  completed = true;
  providerRequestId = requestId;
  circuits?.success(circuitKey);
  return { ok: true, requestId, model: VIDEO_MODEL, state: "pending" };
  } finally {
    await settleDispatchResult(options.ownerId || "", reserved.reservationId, { ok: completed, requestId: providerRequestId }, options.settle);
  }
}

export async function readOwnerVideo(
  requestId: string,
  options: { fetchImpl?: typeof fetch; apiKey?: string; ownerId?: string; circuits?: CircuitRegistry | null; signal?: AbortSignal } = {},
): Promise<VideoStatusResult> {
  if (!REQUEST_ID.test(requestId)) return { ok: false, error: "That video request is not recognized.", status: 400 };
  const apiKey = options.apiKey ?? resolveVideoApiKey();
  if (!apiKey) return { ok: false, error: "Video generation is not configured on the server.", status: 503 };
  // Injected fetchImpl without a registry (tests) stays exempt; production uses the shared breaker.
  const circuits = options.circuits === undefined
    ? (options.fetchImpl ? null : sharedIntegrationCircuits)
    : options.circuits;
  const circuitKey = videoCircuitKey(options.ownerId);
  const admitted = circuits ? circuits.admit(videoCircuitKey(options.ownerId)) : null;
  if (admitted && !admitted.allowed) {
    return { ok: false, error: "Video status is paused after repeated upstream failures. Nothing was queried. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".", status: 503 };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const requestSignal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
  let response: Response;
  try {
    response = await fetchImpl(`https://api.x.ai/v1/videos/${encodeURIComponent(requestId)}`, {
      redirect: "error",
      headers: { authorization: `Bearer ${apiKey}` },
      signal: requestSignal,
    });
  } catch {
    circuits?.failure(circuitKey, { status: null });
    return { ok: false, error: "Could not reach the video service.", status: 502 };
  }
  let body: unknown;
  try {
    const parsed = await readVideoJson(response, requestSignal);
    if (!parsed.ok) {
      if (response.ok) circuits?.success(circuitKey);
      else if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
      else circuits?.success(circuitKey);
      return { ok: false, error: response.ok ? "Video status response exceeded the size limit." : errorMessage(null, response.status, "Video status could not be read."), status: response.ok ? 502 : response.status };
    }
    body = parsed.body;
  } catch (caught) {
    const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
      (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
    if (timedOut) {
      circuits?.failure(circuitKey, { status: null });
      return { ok: false, error: "The video status check timed out.", status: 504 };
    }
    // A 2xx with an unreadable body is a malformed answer, not an outage.
    if (response.ok) circuits?.success(circuitKey);
    else if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") : null });
    else circuits?.success(circuitKey);
    return { ok: false, error: "Video status could not be read.", status: response.status || 502 };
  }
  if (!response.ok) {
    if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") : null });
    else circuits?.success(circuitKey);
    return { ok: false, error: errorMessage(body, response.status, "Video status could not be read."), status: response.status };
  }
  // The provider answered 2xx with a readable record: the destination is live, so the
  // trial lease is released even for terminal failures or pending polls.
  circuits?.success(circuitKey);
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const state = record.status === "done" || record.status === "failed" || record.status === "pending" ? record.status : "pending";
  if (state === "failed") {
    return { ok: false, error: errorMessage(body, 502, "Video generation failed."), status: 502, state: "failed" };
  }
  if (state === "done") {
    const video = record.video && typeof record.video === "object" ? (record.video as Record<string, unknown>) : {};
    const url = typeof video.url === "string" ? video.url : "";
    if (!url.startsWith("https://")) return { ok: false, error: "The video finished without a playable link.", status: 502 };
    return { ok: true, state: "done", url, model: typeof record.model === "string" ? record.model : VIDEO_MODEL };
  }
  return { ok: true, state: "pending" };
}
