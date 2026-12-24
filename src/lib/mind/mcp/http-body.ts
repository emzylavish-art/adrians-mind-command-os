export type CappedBodyResponse = {
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  body?: unknown;
};

export type ReadCappedBodyOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type BodyAbortClassification = "timeout" | "caller_abort" | "oversized" | "stream_error";

const boundResponseSignals = new WeakMap<object, AbortSignal>();

/** Associate a request AbortSignal with a Response so downstream capped readers inherit it automatically. */
export function bindResponseSignal<T extends object>(response: T, signal?: AbortSignal): T {
  if (signal && response && typeof response === "object") {
    boundResponseSignals.set(response, signal);
  }
  return response;
}

/** Retrieve any AbortSignal previously bound to a Response object. */
export function getBoundResponseSignal(response: unknown): AbortSignal | undefined {
  if (!response || typeof response !== "object") return undefined;
  return boundResponseSignals.get(response);
}

/** Shared fetch wrapper that binds init.signal onto the resolved Response for downstream capped readers. */
export async function fetchWithBoundSignal(
  fetchImpl: typeof fetch,
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const response = await fetchImpl(input, init);
  return bindResponseSignal(response, init?.signal ?? undefined);
}

function isTimeoutReason(reason: unknown): boolean {
  if (reason instanceof CappedBodyAbortError) return reason.reason === "timeout";
  if (reason instanceof Error) {
    return reason.name === "TimeoutError" || /timed?s*out/i.test(reason.message);
  }
  if (typeof reason === "string") return /timed?s*out/i.test(reason);
  return false;
}

export class CappedBodyAbortError extends Error {
  readonly reason: "timeout" | "abort";
  readonly cause?: unknown;

  constructor(reason: "timeout" | "abort", cause?: unknown, message?: string) {
    super(
      message ??
        (reason === "timeout"
          ? "Response body read timed out before completion."
          : "Response body read was aborted."),
    );
    this.name = reason === "timeout" ? "TimeoutError" : "AbortError";
    this.reason = reason;
    if (cause !== undefined) this.cause = cause;
  }
}

export function isTimeoutAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (error instanceof CappedBodyAbortError) return error.reason === "timeout";
  if (error instanceof Error && error.name === "TimeoutError") return true;
  if (signal?.aborted && isTimeoutReason(signal.reason)) return true;
  return false;
}

export function classifyBodyReadAbort(
  error: unknown,
  context: { requestSignal?: AbortSignal; callerSignal?: AbortSignal } = {},
): BodyAbortClassification {
  if (isTimeoutAbortError(error, context.requestSignal)) return "timeout";
  if (
    context.callerSignal?.aborted &&
    !isTimeoutReason(context.callerSignal.reason)
  ) {
    return "caller_abort";
  }
  if (error instanceof CappedBodyAbortError && error.reason === "abort") {
    return "caller_abort";
  }
  if (error instanceof Error && error.name === "AbortError") {
    return "caller_abort";
  }
  if (error instanceof Error && /exceeded|size limit|too large/i.test(error.message)) {
    return "oversized";
  }
  return "stream_error";
}

function normalizeOptions(options?: ReadCappedBodyOptions | AbortSignal): ReadCappedBodyOptions {
  if (!options) return {};
  if ("aborted" in options && typeof (options as AbortSignal).aborted === "boolean") {
    return { signal: options as AbortSignal };
  }
  return options as ReadCappedBodyOptions;
}

function toAbortError(signal: AbortSignal, forcedTimeout: boolean): CappedBodyAbortError {
  const reason = signal.reason;
  if (forcedTimeout || isTimeoutReason(reason)) {
    return new CappedBodyAbortError("timeout", reason);
  }
  return new CappedBodyAbortError("abort", reason);
}

function resolveEffectiveSignal(
  response: unknown,
  options?: ReadCappedBodyOptions | AbortSignal,
): { signal?: AbortSignal; cleanup: () => void; isInternalTimeout: () => boolean } {
  const normalized = normalizeOptions(options);
  const callerOrBound = normalized.signal ?? getBoundResponseSignal(response);
  const timeoutMs = normalized.timeoutMs;
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      const err = new Error("Response body read timed out before completion.");
      err.name = "TimeoutError";
      controller.abort(err);
    }, timeoutMs);
    const signal = callerOrBound ? AbortSignal.any([callerOrBound, controller.signal]) : controller.signal;
    return {
      signal,
      cleanup: () => clearTimeout(timer),
      isInternalTimeout: () => timedOut,
    };
  }
  return {
    signal: callerOrBound,
    cleanup: () => undefined,
    isInternalTimeout: () => false,
  };
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onAbortCancel: () => void,
  isInternalTimeout: () => boolean,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => undefined);
    onAbortCancel();
    return Promise.reject(toAbortError(signal, isInternalTimeout()));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      onAbortCancel();
      reject(toAbortError(signal, isInternalTimeout()));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) {
          reject(toAbortError(signal, isInternalTimeout()));
        } else {
          reject(error);
        }
      },
    );
  });
}

/** Enforce the raw byte cap and request deadline while reading binary response streams. */
export async function readCappedBytes(
  response: CappedBodyResponse,
  maxBytes: number,
  options?: ReadCappedBodyOptions | AbortSignal,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  const { signal, cleanup, isInternalTimeout } = resolveEffectiveSignal(response, options);
  const body = response.body as { getReader?: () => ReadableStreamDefaultReader<Uint8Array>; cancel?: (reason?: unknown) => Promise<void> } | null | undefined;
  try {
    if (signal?.aborted) {
      void body?.cancel?.(signal.reason).catch(() => undefined);
      throw toAbortError(signal, isInternalTimeout());
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      void body?.cancel?.().catch(() => undefined);
      return { ok: false };
    }
    if (body && typeof body.getReader === "function") {
      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      const cancelReader = () => {
        void reader.cancel(signal?.reason).catch(() => undefined);
      };
      try {
        for (;;) {
          if (signal?.aborted) {
            cancelReader();
            throw toAbortError(signal, isInternalTimeout());
          }
          const { done, value } = await raceWithSignal(reader.read(), signal, cancelReader, isInternalTimeout);
          if (done) {
            const out = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
              out.set(chunk, offset);
              offset += chunk.byteLength;
            }
            return { ok: true, bytes: out };
          }
          total += value.byteLength;
          if (total > maxBytes) {
            // A hostile or broken cancel hook must not delay the cap result.
            void reader.cancel().catch(() => undefined);
            return { ok: false };
          }
          chunks.push(value);
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* reader may already be released or canceled */
        }
      }
    }
    if (typeof response.arrayBuffer === "function") {
      const buf = await raceWithSignal(
        response.arrayBuffer(),
        signal,
        () => void body?.cancel?.(signal?.reason).catch(() => undefined),
        isInternalTimeout,
      );
      const bytes = new Uint8Array(buf);
      return bytes.byteLength > maxBytes ? { ok: false } : { ok: true, bytes };
    }
    const text = await raceWithSignal(
      response.text(),
      signal,
      () => void body?.cancel?.(signal?.reason).catch(() => undefined),
      isInternalTimeout,
    );
    const bytes = new TextEncoder().encode(text);
    return bytes.byteLength > maxBytes ? { ok: false } : { ok: true, bytes };
  } finally {
    cleanup();
  }
}

/** Enforce the raw byte cap and request deadline while reading text responses, before parsing or redaction. */
export async function readCappedBody(
  response: CappedBodyResponse,
  maxBytes: number,
  options?: ReadCappedBodyOptions | AbortSignal,
): Promise<{ ok: true; text: string } | { ok: false }> {
  const { signal, cleanup, isInternalTimeout } = resolveEffectiveSignal(response, options);
  const body = response.body as { getReader?: () => ReadableStreamDefaultReader<Uint8Array>; cancel?: (reason?: unknown) => Promise<void> } | null | undefined;
  try {
    if (signal?.aborted) {
      void body?.cancel?.(signal.reason).catch(() => undefined);
      throw toAbortError(signal, isInternalTimeout());
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      void body?.cancel?.().catch(() => undefined);
      return { ok: false };
    }
    if (body && typeof body.getReader === "function") {
      const reader = body.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      let text = "";
      const cancelReader = () => {
        void reader.cancel(signal?.reason).catch(() => undefined);
      };
      try {
        for (;;) {
          if (signal?.aborted) {
            cancelReader();
            throw toAbortError(signal, isInternalTimeout());
          }
          const { done, value } = await raceWithSignal(reader.read(), signal, cancelReader, isInternalTimeout);
          if (done) return { ok: true, text: text + decoder.decode() };
          total += value.byteLength;
          if (total > maxBytes) {
            // A hostile or broken cancel hook must not delay the cap result.
            void reader.cancel().catch(() => undefined);
            return { ok: false };
          }
          text += decoder.decode(value, { stream: true });
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* reader may already be released or canceled */
        }
      }
    }
    // Compatibility for existing text-only fixture/adapters. Streaming transports
    // expose body so production can stop before materializing the full response.
    const text = await raceWithSignal(
      response.text(),
      signal,
      () => void body?.cancel?.(signal?.reason).catch(() => undefined),
      isInternalTimeout,
    );
    return new TextEncoder().encode(text).byteLength > maxBytes ? { ok: false } : { ok: true, text };
  } finally {
    cleanup();
  }
}
