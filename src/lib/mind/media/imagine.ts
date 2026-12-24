import { imagineUsageAttempt } from "./imagine-usage.ts";
import type { UsageRecorder } from "../usage-observation.server.ts";
import { dispatchContext, reserveDispatchAttempt, settleDispatchResult, type ReserveDispatch, type SettleDispatch } from "../dispatch-attempt.ts";
import type { MonetaryDispatchContext } from "../financial-policy.ts";
import { IMAGINE_MAX_N, checkImagineRateLimit, imagineRateLimitKey, mapImagineHttpError } from "./harden.ts";
import { imagineUsage, reserveImagine } from "./spend-ledger.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "../integration-resilience.ts";
import { readCappedBody } from "../mcp/http-body.ts";

/** Process fallback key when no owner meter is supplied; HTTP/agent paths pass owner:<id>. */
export const IMAGINE_CIRCUIT_KEY = "media:imagine";
import { fetchPinnedUrl, resolveAndPinUrl, type LookupFn } from "./ssrf.ts";
import { resolveImageApiKey } from "./xai-key.ts";
import { MAX_DATA_URL_CHARS, MAX_IMAGES_PER_TURN } from "./types.ts";
import {
  GROK_IMAGINE_QUALITY_MODEL,
  normalizeImaginePrompt,
  resolveImagineModel,
  XAI_IMAGES_EDITS_URL,
  XAI_IMAGES_GENERATIONS_URL,
} from "./imagine-shared.ts";

export {
  GROK_IMAGINE_MODEL,
  GROK_IMAGINE_QUALITY_MODEL,
  GROK_IMAGINE_MODELS,
  resolveImagineModel,
  normalizeImaginePrompt,
  parseImagineCommand,
  XAI_IMAGES_EDITS_URL,
  XAI_IMAGES_GENERATIONS_URL,
  XAI_IMAGE_VARIATIONS_SUPPORTED,
  XAI_MULTI_IMAGE_EDITS_SUPPORTED,
} from "./imagine-shared.ts";
export type { GrokImagineModel } from "./imagine-shared.ts";

export type ImagineRequest = {
  prompt: string;
  /** 1–4; capped at MAX_IMAGES_PER_TURN */
  n?: number;
  model?: string;
  /** Prefer b64_json so images persist without a remote URL. */
  responseFormat?: "b64_json" | "url";
};

export type ImagineImage = {
  dataUrl: string;
  mime: string;
  /** Present when the API returned a temporary URL that we downloaded. */
  sourceUrl?: string;
};

export type ImagineResult =
  | { ok: true; model: string; reportedModel?: string; images: ImagineImage[]; usage?: unknown }
  | { ok: false; error: string; status?: number; approvalId?: string };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Four maximum returned data URLs plus bounded provider metadata. */
export const MAX_IMAGINE_RESPONSE_BYTES = MAX_DATA_URL_CHARS * MAX_IMAGES_PER_TURN + 512_000;

async function readImagineJson(response: Response, signal?: AbortSignal): Promise<{ ok: true; body: unknown } | { ok: false }> {
  // Compatibility for test transports that expose json() but no Fetch body stream.
  if (response.body === undefined) return { ok: true, body: await response.json() };
  const capped = await readCappedBody(response, MAX_IMAGINE_RESPONSE_BYTES, { signal });
  return capped.ok ? { ok: true, body: JSON.parse(capped.text) as unknown } : { ok: false };
}

function clampCount(n: unknown): number {
  const num = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(num) || num < 1) return 1;
  return Math.min(IMAGINE_MAX_N, MAX_IMAGES_PER_TURN, Math.floor(num));
}


function mimeFromB64Header(b64: string, hinted?: string): string {
  if (hinted && /^image\/(png|jpeg|jpg|gif|webp)$/i.test(hinted)) {
    return hinted.toLowerCase().replace("image/jpg", "image/jpeg");
  }
  try {
    const head = Buffer.from(b64.slice(0, 32), "base64");
    if (head[0] === 0x89 && head[1] === 0x50) return "image/png";
    if (head[0] === 0xff && head[1] === 0xd8) return "image/jpeg";
    if (head[0] === 0x47 && head[1] === 0x49) return "image/gif";
    if (head[0] === 0x52 && head[1] === 0x49) return "image/webp";
  } catch {
    /* ignore */
  }
  return "image/jpeg";
}

function dataUrlFromB64(b64: string, mimeHint?: string): { ok: true; dataUrl: string; mime: string } | { ok: false; error: string } {
  const cleaned = b64.replace(/\s+/g, "");
  if (!cleaned) return { ok: false, error: "The image API returned empty image data." };
  const mime = mimeFromB64Header(cleaned, mimeHint);
  const dataUrl = `data:${mime};base64,${cleaned}`;
  if (dataUrl.length > MAX_DATA_URL_CHARS) {
    return { ok: false, error: "A generated image was too large to keep as a data URL." };
  }
  return { ok: true, dataUrl, mime };
}

async function downloadUrlToDataUrl(
  url: string,
  fetchImpl: FetchLike,
  lookup?: LookupFn,
): Promise<{ ok: true; dataUrl: string; mime: string } | { ok: false; error: string }> {
  const pinned = await resolveAndPinUrl(url, lookup);
  if (!pinned.ok) return pinned;

  // Production: connect to the pinned address (no redirects).
  // Tests: after a successful pin check, a custom fetchImpl may supply bytes.
  if (fetchImpl !== fetch) {
    let response: Response;
    try {
      response = await fetchImpl(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(20_000) });
    } catch {
      return { ok: false, error: "Could not download the generated image URL." };
    }
    if (!response.ok) {
      return { ok: false, error: `Downloading the generated image failed (HTTP ${response.status}).` };
    }
    const contentType = (response.headers.get("content-type") || "image/jpeg").split(";")[0]!.trim();
    let buf: Buffer;
    try {
      buf = Buffer.from(await response.arrayBuffer());
    } catch {
      // The image host answered 2xx; a body that breaks mid-read is a malformed
      // reply, not a transport outage.
      return { ok: false, error: "Could not download the generated image URL." };
    }
    if (buf.byteLength > Math.floor(MAX_DATA_URL_CHARS * 0.75)) {
      return { ok: false, error: "Downloaded image exceeded the size cap." };
    }
    return dataUrlFromB64(buf.toString("base64"), contentType.startsWith("image/") ? contentType : "image/jpeg");
  }

  const downloaded = await fetchPinnedUrl(url, { lookup, maxBytes: Math.floor(MAX_DATA_URL_CHARS * 0.75) });
  if (!downloaded.ok) return downloaded;
  const b64 = downloaded.bytes.toString("base64");
  return dataUrlFromB64(b64, downloaded.contentType.startsWith("image/") ? downloaded.contentType : "image/jpeg");
}

function checkOwnerRate(meter?: { ownerId: string; sessionId?: string }) {
  if (!meter?.ownerId?.trim()) return { ok: false as const, error: "Imagine requires an owner id for spend controls.", status: 400 };
  const rate = checkImagineRateLimit(imagineRateLimitKey(meter));
  return rate.ok ? null : { ok: false as const, error: rate.error, status: 429 };
}

async function reserveImageDispatch(input: { ownerId: string; model: string; n: number }, context: MonetaryDispatchContext, reserve?: ReserveDispatch, settle?: SettleDispatch) {
  // Check the image-specific allowance before reserving an account attempt. The atomic reservation below rechecks concurrent use.
  try {
    const usage = await imagineUsage(input.ownerId);
    if (usage.remaining < input.n) return { ok: false as const, error: "Daily Imagine cap reached. Check the remaining allowance.", status: 429 };
  } catch { return { ok: false as const, error: "Image usage could not be verified. The provider was not called.", status: 503 }; }
  const account = await reserveDispatchAttempt(input.ownerId, context, reserve);
  if (!account.ok) return account;
  const image = await reserveImagine(input);
  if (!image.ok) { await settleDispatchResult(input.ownerId, account.reservationId, { ok: false, dispatched: false }, settle); return image; }
  return { ...image, accountReservationId: account.reservationId };
}

/**
 * Call xAI Grok Imagine (`POST /v1/images/generations`).
 * Prefers b64_json; when only a URL is returned, downloads it server-side into a data URL.
 */
export async function generateImagineImages(
  input: ImagineRequest,
  options: {
    apiKey?: string;
    fetchImpl?: FetchLike;
    endpoint?: string;
    lookup?: LookupFn;
    /** Required for production spend controls (rate limit + daily ledger). */
    recordUsage?: UsageRecorder;
    meter?: { ownerId: string; sessionId?: string; chatId?: string; operationId?: string; taskId?: string; projectId?: string };
    /** Test-only escape hatch — never set from HTTP/agent routes. */
    skipSpendControls?: boolean;
    /** Server/test dependency; cannot be supplied by an HTTP caller. */
    reserveDispatch?: ReserveDispatch;
    settleDispatch?: SettleDispatch;
    circuits?: CircuitRegistry | null;
    circuitKey?: string;
    signal?: AbortSignal;
  } = {},
): Promise<ImagineResult> {
  const normalized = normalizeImaginePrompt(input.prompt);
  if (!normalized.ok) return normalized;

  const model = resolveImagineModel(input.model);
  const n = clampCount(input.n);

  const rejected = options.skipSpendControls ? null : checkOwnerRate(options.meter);
  if (rejected) return rejected;
  const apiKey = options.apiKey ?? resolveImageApiKey();
  if (!apiKey) {
    return {
      ok: false,
      error: "Image generation is not configured on the server.",
      status: 503,
    };
  }
  const responseFormat = input.responseFormat ?? "b64_json";
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = options.endpoint ?? XAI_IMAGES_GENERATIONS_URL;

  // Injected fetchImpl without a registry (tests) stays exempt; production uses the shared breaker.
  const circuits = options.circuits === undefined
    ? (options.fetchImpl ? null : sharedIntegrationCircuits)
    : options.circuits;
  const circuitKey = options.circuitKey ?? (options.meter?.ownerId ? "owner:" + options.meter.ownerId + ":media:imagine" : IMAGINE_CIRCUIT_KEY);
  const admitted = circuits ? circuits.admit(circuitKey) : null;
  if (admitted && !admitted.allowed) {
    return { ok: false, error: "Image generation is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".", status: 503 };
  }

  const attempt = imagineUsageAttempt({ ownerId: options.meter?.ownerId, chatId: options.meter?.chatId,
    model, stage: "generation", operationId: options.meter?.operationId, record: options.recordUsage });
  try { await attempt.prepare(); }
  catch { circuits?.success(circuitKey); return { ok: false, error: "Execution accounting is unavailable. The image provider was not contacted.", status: 503 }; }
  let reservation: Awaited<ReturnType<typeof reserveImageDispatch>> | null = null;
  if (!options.skipSpendControls) {
    try {
      reservation = await reserveImageDispatch({
        ownerId: options.meter?.ownerId ?? "",
        model,
        n: n,
      }, dispatchContext({ operationId: options.meter?.operationId, taskId: options.meter?.taskId, projectId: options.meter?.projectId, provider: "xai", model, stage: "image-generate", args: { prompt: normalized.prompt, n, model, responseFormat }, textOnly: false }), options.reserveDispatch, options.settleDispatch);
    } catch {
      // The pre-dispatch budget guard failed locally: nothing reached the image
      // provider, so release any half-open trial lease instead of holding it.
      circuits?.success(circuitKey);
      return attempt.finish({ ok: false, error: "The image budget could not be verified. The image provider was not contacted.", status: 503 });
    }
  }
  if (reservation && !reservation.ok) { circuits?.success(circuitKey); return attempt.finish(reservation); }
  let monetaryCompleted = false;
  let providerRequestId: string | null = null;
  let response: Response | undefined;
  let usagePayload: unknown;
  const finish = (result: ImagineResult) => attempt.finish(result, response, usagePayload);
  const requestSignal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000);
  try {
  try {
    attempt.dispatch();
    response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      signal: requestSignal,
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        ...(model === GROK_IMAGINE_QUALITY_MODEL ? { quality: "low" } : {}),
        prompt: normalized.prompt,
        n,
        response_format: responseFormat,
      }),
    });
  } catch {
    circuits?.failure(circuitKey, { status: null });
    return finish({ ok: false, error: "Could not reach the xAI image generation endpoint.", status: 502 });
  }

  providerRequestId = response.headers.get("x-request-id");
  let body: unknown;
  try {
    const parsed = await readImagineJson(response, requestSignal);
    if (!parsed.ok) {
      if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
      else circuits?.success(circuitKey);
      return finish({ ok: false, error: response.ok ? "Image generation response exceeded the supported size." : `Image generation failed (HTTP ${response.status}).`, status: response.ok ? 502 : response.status });
    }
    body = parsed.body;
  } catch (caught) {
    const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
      (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
    if (timedOut) {
      // Our own 60 s deadline aborted the body read: that is an upstream
      // timeout, not a malformed 2xx answer, so it still pauses the breaker.
      circuits?.failure(circuitKey, { status: null });
      return finish({ ok: false, error: "The image generation request timed out. Nothing was returned.", status: 504 });
    }
    if (response.ok) circuits?.success(circuitKey);
    else if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") : null });
    else circuits?.success(circuitKey);
    return finish({
      ok: false,
      error: `Image generation returned a non-JSON response (HTTP ${response.status}).`,
      status: response.status,
    });
  }

  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  usagePayload = record;
  if (!response.ok) {
    const err = record.error;
    const raw =
      typeof err === "string"
        ? err
        : err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string"
          ? String((err as { message: string }).message)
          : `Image generation failed (HTTP ${response.status}).`;
    if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") : null });
    // A non-retryable refusal still means the image endpoint answered: resolve any trial lease.
    else if (circuits) circuits.success(circuitKey);
    return finish({ ok: false, error: mapImagineHttpError(response.status, raw), status: response.status });
  }

  const rawData = Array.isArray(record.data) ? record.data : [];
  if (rawData.length === 0) {
    // The endpoint answered 2xx; an empty image list is not a transport outage.
    circuits?.success(circuitKey);
    return finish({ ok: false, error: "Image generation returned no images.", status: response.status });
  }

  const images: ImagineImage[] = [];
  for (const item of rawData) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.b64_json === "string" && row.b64_json) {
      const built = dataUrlFromB64(row.b64_json, typeof row.mime_type === "string" ? row.mime_type : undefined);
      if (!built.ok) { circuits?.success(circuitKey); return finish({ ok: false, error: built.error, status: response.status }); }
      images.push({ dataUrl: built.dataUrl, mime: built.mime });
      continue;
    }
    if (typeof row.url === "string" && row.url) {
      let downloaded: Awaited<ReturnType<typeof downloadUrlToDataUrl>>;
      try {
        downloaded = await downloadUrlToDataUrl(row.url, fetchImpl, options.lookup);
      } catch {
        // The endpoint already answered 2xx: a local download fault is not an
        // upstream outage, so release the half-open lease and return honestly.
        circuits?.success(circuitKey);
        return finish({ ok: false, error: "Could not download the generated image URL.", status: response.status });
      }
      if (!downloaded.ok) { circuits?.success(circuitKey); return finish({ ok: false, error: downloaded.error, status: response.status }); }
      images.push({ dataUrl: downloaded.dataUrl, mime: downloaded.mime, sourceUrl: row.url });
    }
  }

  if (images.length === 0) {
    circuits?.success(circuitKey);
    return finish({ ok: false, error: "Image generation returned no usable image payloads.", status: response.status });
  }

  const resolvedModel = typeof record.model === "string" && record.model ? record.model : model;
  await reservation?.confirm();
  monetaryCompleted = true;
  circuits?.success(circuitKey);
  return finish({
    ok: true,
    model: resolvedModel,
    reportedModel: typeof record.model === "string" && record.model.trim() ? record.model : undefined,
    images,
    usage: record.usage,
  });
  } finally {
    await settleDispatchResult(options.meter?.ownerId || "", reservation?.accountReservationId, { ok: monetaryCompleted, requestId: providerRequestId }, options.settleDispatch);
  }
}



export type ImagineEditRequest = {
  prompt: string;
  /** Single input (legacy). Prefer imageDataUrls for one or many. */
  imageDataUrl?: string;
  /** One or more data:image/... inputs. Live-confirmed: API accepts `image_urls: string[]`. */
  imageDataUrls?: string[];
  model?: string;
  responseFormat?: "b64_json" | "url";
};


export function collectEditImageUrls(input: ImagineEditRequest): string[] {
  const urls: string[] = [];
  for (const value of input.imageDataUrls ?? []) {
    if (typeof value === "string" && value.startsWith("data:image/")) urls.push(value);
  }
  if (typeof input.imageDataUrl === "string" && input.imageDataUrl.startsWith("data:image/")) {
    if (!urls.includes(input.imageDataUrl)) urls.unshift(input.imageDataUrl);
  }
  return [...new Set(urls)].slice(0, 4);
}

/**
 * Edit one or more images with Grok Imagine via POST /v1/images/edits.
 * Imagine 2.0 uses typed image objects. The original model uses the legacy URL fields.
 * Multipart and raw-string `image` fields are rejected by the API.
 */
export async function editImagineImage(
  input: ImagineEditRequest,
  options: {
    apiKey?: string;
    fetchImpl?: FetchLike;
    endpoint?: string;
    lookup?: LookupFn;
    recordUsage?: UsageRecorder;
    meter?: { ownerId: string; sessionId?: string; chatId?: string; operationId?: string; taskId?: string; projectId?: string };
    skipSpendControls?: boolean;
    reserveDispatch?: ReserveDispatch;
    settleDispatch?: SettleDispatch;
    circuits?: CircuitRegistry | null;
    circuitKey?: string;
    signal?: AbortSignal;
  } = {},
): Promise<ImagineResult> {
  const normalized = normalizeImaginePrompt(input.prompt);
  if (!normalized.ok) return normalized;
  const supplied = [...(input.imageDataUrls ?? []), ...(input.imageDataUrl ? [input.imageDataUrl] : [])];
  if (supplied.some(value => typeof value !== "string" || !value.startsWith("data:image/"))) return { ok: false, error: "Every selected edit image must be a valid image data URL. No image was silently omitted.", status: 400 };
  if (new Set(supplied).size > 4) return { ok: false, error: "Choose at most four edit images. No selection was truncated.", status: 400 };
  const imageUrls = collectEditImageUrls(input);
  if (imageUrls.length === 0) {
    return { ok: false, error: "Edit with Imagine needs at least one image data URL as input.", status: 400 };
  }
  for (const imageUrl of imageUrls) {
    if (imageUrl.length > MAX_DATA_URL_CHARS) {
      return { ok: false, error: "That edit image is too large.", status: 413 };
    }
  }

  const rejected = options.skipSpendControls ? null : checkOwnerRate(options.meter);
  if (rejected) return rejected;
  const apiKey = options.apiKey ?? resolveImageApiKey();
  if (!apiKey) {
    return {
      ok: false,
      error: "Image editing is not configured on the server.",
      status: 503,
    };
  }

  const model = resolveImagineModel(input.model);
  const responseFormat = input.responseFormat ?? "b64_json";
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = options.endpoint ?? XAI_IMAGES_EDITS_URL;

  // Injected fetchImpl without a registry (tests) stays exempt; production uses the shared breaker.
  const circuits = options.circuits === undefined
    ? (options.fetchImpl ? null : sharedIntegrationCircuits)
    : options.circuits;
  const circuitKey = options.circuitKey ?? (options.meter?.ownerId ? "owner:" + options.meter.ownerId + ":media:imagine" : IMAGINE_CIRCUIT_KEY);
  const admitted = circuits ? circuits.admit(circuitKey) : null;
  if (admitted && !admitted.allowed) {
    return { ok: false, error: "Image editing is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".", status: 503 };
  }

  const requestBody: Record<string, unknown> = {
    model,
    prompt: normalized.prompt,
    response_format: responseFormat,
  };
  if (model === GROK_IMAGINE_QUALITY_MODEL) {
    requestBody.quality = "low";
    const images = imageUrls.map((url) => ({ type: "image_url", url }));
    if (images.length === 1) requestBody.image = images[0];
    else requestBody.images = images;
  } else if (imageUrls.length === 1) requestBody.image_url = imageUrls[0];
  else requestBody.image_urls = imageUrls;

  const attempt = imagineUsageAttempt({ ownerId: options.meter?.ownerId, chatId: options.meter?.chatId,
    model, stage: "edit", operationId: options.meter?.operationId, record: options.recordUsage });
  try { await attempt.prepare(); }
  catch { circuits?.success(circuitKey); return { ok: false, error: "Execution accounting is unavailable. The image provider was not contacted.", status: 503 }; }
  let reservation: Awaited<ReturnType<typeof reserveImageDispatch>> | null = null;
  if (!options.skipSpendControls) {
    try {
      reservation = await reserveImageDispatch({
        ownerId: options.meter?.ownerId ?? "",
        model,
        n: 1,
      }, dispatchContext({ operationId: options.meter?.operationId, taskId: options.meter?.taskId, projectId: options.meter?.projectId, provider: "xai", model, stage: "image-edit", args: requestBody, textOnly: false }), options.reserveDispatch, options.settleDispatch);
    } catch {
      // The pre-dispatch budget guard failed locally: nothing reached the editing
      // provider, so release any half-open trial lease instead of holding it.
      circuits?.success(circuitKey);
      return attempt.finish({ ok: false, error: "The image budget could not be verified. The image editing provider was not contacted.", status: 503 });
    }
  }
  if (reservation && !reservation.ok) { circuits?.success(circuitKey); return attempt.finish(reservation); }
  let monetaryCompleted = false;
  let providerRequestId: string | null = null;
  let response: Response | undefined;
  let usagePayload: unknown;
  const finish = (result: ImagineResult) => attempt.finish(result, response, usagePayload);
  const requestSignal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000);
  try {
  try {
    attempt.dispatch();
    response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      signal: requestSignal,
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });
  } catch {
    circuits?.failure(circuitKey, { status: null });
    return finish({ ok: false, error: "Could not reach the xAI image edits endpoint.", status: 502 });
  }

  providerRequestId = response.headers.get("x-request-id");
  let responseJson: unknown;
  try {
    const parsed = await readImagineJson(response, requestSignal);
    if (!parsed.ok) {
      if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
      else circuits?.success(circuitKey);
      return finish({ ok: false, error: response.ok ? "Image editing response exceeded the supported size." : `Image editing failed (HTTP ${response.status}).`, status: response.ok ? 502 : response.status });
    }
    responseJson = parsed.body;
  } catch (caught) {
    const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
      (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
    if (timedOut) {
      circuits?.failure(circuitKey, { status: null });
      return finish({ ok: false, error: "The image editing request timed out. Nothing was returned.", status: 504 });
    }
    if (response.ok) circuits?.success(circuitKey);
    else if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") : null });
    else circuits?.success(circuitKey);
    return finish({
      ok: false,
      error: `Image editing returned a non-JSON response (HTTP ${response.status}).`,
      status: response.status,
    });
  }

  const record = responseJson && typeof responseJson === "object" ? (responseJson as Record<string, unknown>) : {};
  usagePayload = record;
  if (!response.ok) {
    const err = record.error;
    const raw =
      typeof err === "string"
        ? err
        : err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string"
          ? String((err as { message: string }).message)
          : `Image editing failed (HTTP ${response.status}).`;
    if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") : null });
    // A non-retryable refusal still means the editing endpoint answered: resolve any trial lease.
    else if (circuits) circuits.success(circuitKey);
    return finish({ ok: false, error: mapImagineHttpError(response.status, raw), status: response.status });
  }

  const rawData = Array.isArray(record.data) ? record.data : [];
  if (rawData.length === 0) {
    circuits?.success(circuitKey);
    return finish({ ok: false, error: "Image editing returned no images.", status: response.status });
  }

  const images: ImagineImage[] = [];
  for (const item of rawData) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.b64_json === "string" && row.b64_json) {
      const built = dataUrlFromB64(row.b64_json, typeof row.mime_type === "string" ? row.mime_type : undefined);
      if (!built.ok) { circuits?.success(circuitKey); return finish({ ok: false, error: built.error, status: response.status }); }
      images.push({ dataUrl: built.dataUrl, mime: built.mime });
      continue;
    }
    if (typeof row.url === "string" && row.url) {
      let downloaded: Awaited<ReturnType<typeof downloadUrlToDataUrl>>;
      try {
        downloaded = await downloadUrlToDataUrl(row.url, fetchImpl, options.lookup);
      } catch {
        // The endpoint already answered 2xx: a local download fault is not an
        // upstream outage, so release the half-open lease and return honestly.
        circuits?.success(circuitKey);
        return finish({ ok: false, error: "Could not download the generated image URL.", status: response.status });
      }
      if (!downloaded.ok) { circuits?.success(circuitKey); return finish({ ok: false, error: downloaded.error, status: response.status }); }
      images.push({ dataUrl: downloaded.dataUrl, mime: downloaded.mime, sourceUrl: row.url });
    }
  }

  if (images.length === 0) {
    circuits?.success(circuitKey);
    return finish({ ok: false, error: "Image editing returned no usable image payloads.", status: response.status });
  }

  const resolvedModel = typeof record.model === "string" && record.model ? record.model : model;
  await reservation?.confirm();
  monetaryCompleted = true;
  circuits?.success(circuitKey);
  return finish({
    ok: true,
    model: resolvedModel,
    reportedModel: typeof record.model === "string" && record.model.trim() ? record.model : undefined,
    images,
    usage: record.usage,
  });
  } finally {
    await settleDispatchResult(options.meter?.ownerId || "", reservation?.accountReservationId, { ok: monetaryCompleted, requestId: providerRequestId }, options.settleDispatch);
  }
}
