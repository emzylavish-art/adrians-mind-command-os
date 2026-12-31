import { SSE_HEADERS, SSE_PING_INTERVAL_MS, createSseFeed, pushSse, reportedModel, type ModelUsage } from "./stream.ts";
import { withFailureEnvelope } from "./failure-envelope.ts";
import { CHAT_DISCONNECT_REPLY, CHAT_TIMEOUT_REPLY, chatTurnTimeoutMs } from "./turn-timeouts.ts";
export { CHAT_DISCONNECT_REPLY };
import type { DispatchOutcome } from "./dispatch-attempt.ts";
import type { ChatContent } from "./media/types.ts";
import { providerErrorCode } from "./turn-error.ts";
import type { CircuitRegistry } from "./integration-resilience.ts";

export const STOPPED_REPLY = "Stopped. The unfinished reply was not saved.";
const PROVIDER_URL = "https://api.x.ai/v1/chat/completions";

export type RelayMessage = { role: string; content: ChatContent };

export function combineAbort(incoming: AbortSignal, timeoutMs: number): {
  signal: AbortSignal;
  abort: () => void;
  stop: () => void;
  reason: () => "cancel" | "timeout" | null;
} {
  const controller = new AbortController();
  let reason: "cancel" | "timeout" | null = null;
  const abortAs = (next: "cancel" | "timeout") => {
    if (controller.signal.aborted) return;
    reason = next;
    controller.abort(new DOMException(next === "timeout" ? "The operation timed out" : "The operation was aborted", next === "timeout" ? "TimeoutError" : "AbortError"));
  };
  const timer = setTimeout(() => abortAs("timeout"), timeoutMs);
  const onIncoming = () => abortAs("cancel");
  if (incoming.aborted) onIncoming();
  else incoming.addEventListener("abort", onIncoming, { once: true });
  return {
    signal: controller.signal,
    abort: () => abortAs("cancel"),
    reason: () => reason,
    stop: () => {
      clearTimeout(timer);
      incoming.removeEventListener("abort", onIncoming);
    },
  };
}

export type RelayModelParams = {
  temperature?: number;
  max_tokens?: number;
  reasoning_effort?: "low" | "medium" | "high" | "xhigh";
};

/** Exposed for unit tests that assert the outgoing provider JSON. */
export function buildRelayModelBody(model: string, messages: RelayMessage[], params: RelayModelParams = {}) {
  const body: Record<string, unknown> = {
    model,
    messages,
    max_tokens: params.max_tokens ?? 500,
    temperature: params.temperature ?? 0.4,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (params.reasoning_effort) body.reasoning_effort = params.reasoning_effort;
  return body;
}

export function relayModelStream(input: {
  apiKey: string;
  model: string;
  messages: RelayMessage[];
  usedIds: string[];
  requestSignal: AbortSignal;
  fetchImpl?: typeof fetch;
  onDispatch?: () => void;
  timeoutMs?: number;
  url?: string;
  params?: RelayModelParams;
  /** Optional metadata echoed on the done event (e.g. selected/resolved tier). */
  meta?: Record<string, unknown>;
  /** Exactly once for success, interruption or cancellation; absent money remains unknown. */
  onSettled?: (result: DispatchOutcome) => Promise<void>;
  /** Called only after an xAI 401 or 400 auth failure. Must not receive the key. */
  authFallback?: () => Promise<{ ok: true; text: string; model: string; provider: string } | { ok: false; error: string }>;
  /** Optional provider breaker; callers pass owner:<id>:grok. */
  circuits?: CircuitRegistry;
  circuitKey?: string;
}): Response {
  const linked = combineAbort(input.requestSignal, input.timeoutMs ?? chatTurnTimeoutMs());
  const encoder = new TextEncoder();
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let closed = false;
  let dispatched = false;
  let requestId: string | null = null;
  let settled = false;
  // True once this relay attempt recorded a real outage (5xx/429/408/timeout or a
  // dropped transport). A caller abort or breaker stop must not overwrite it.
  let outageRecorded = false;
  // True only when this attempt was admitted through the breaker; a stop before
  // admission must never settle an open breaker.
  let admittedTrial = false;
  // True once this attempt recorded any breaker outcome (success or failure).
  // Later local bookkeeping throws (stream enqueue/close/serialisation) must
  // never overwrite that recorded outcome.
  let breakerSettled = false;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  const stopPing = () => {
    if (pingTimer !== undefined) {
      clearInterval(pingTimer);
      pingTimer = undefined;
    }
  };
  const settle = async (ok: boolean) => {
    if (settled) return;
    settled = true;
    try { await input.onSettled?.({ ok, dispatched, requestId }); } catch { /* Reservation remains held; response delivery is preserved. */ }
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      pingTimer = setInterval(() => {
        if (closed) { stopPing(); return; }
        try { controller.enqueue(encoder.encode(": ping\n\n")); } catch { stopPing(); }
      }, SSE_PING_INTERVAL_MS);
      const send = (event: string, data: unknown) => {
        if (closed) return;
        const payload = (event === "error" || event === "canceled") && data && typeof data === "object" ? withFailureEnvelope({ ...data, ...(input.meta?.helperReceipts ? { helperReceipts: input.meta.helperReceipts } : {}) }, {
          subsystem: "chat", operationKind: "generation", stage: "response", outcome: "unknown", retryPolicy: event === "canceled" ? "never" : "replay-receipt",
          operationId: typeof input.meta?.resourceOperationId === "string" ? input.meta.resourceOperationId : null,
          provider: typeof input.meta?.provider === "string" ? input.meta.provider : "xai",
        }) : data;
        const encoded = encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
        try {
          controller.enqueue(encoded);
        } catch (error) {
          if (error instanceof TypeError && ((error as { code?: unknown }).code === "ERR_INVALID_STATE" || /closed|state|enqueue/i.test(error.message))) {
            closed = true;
            stopPing();
            return;
          }
          throw error;
        }
      };
      const finish = async (ok = false) => {
        stopPing();
        await settle(ok);
        if (closed) return;
        closed = true;
        linked.stop();
        try {
          controller.close();
        } catch {
          /* already closed by cancel */
        }
      };
      const canceled = async () => {
        try {
          await reader?.cancel();
        } catch {
          /* the provider reader is already closed */
        }
        // A caller stop is not an outage; release a half-open trial lease unless
        // this attempt already recorded a real upstream failure or was never
        // admitted (an open breaker must stay open).
        if (admittedTrial && !outageRecorded && !breakerSettled && input.circuits && input.circuitKey) { breakerSettled = true; input.circuits.success(input.circuitKey); }
        send("canceled", { error: STOPPED_REPLY, code: "user_stopped" });
        await finish();
      };
      const stopped = async () => {
        if (linked.reason() === "timeout") {
          try {
            await reader?.cancel();
          } catch {
            /* the provider reader is already closed */
          }
          // An upstream timeout counts toward the provider breaker only for an
          // admitted attempt; a timeout before admission must not add a failure to
          // an already-open breaker. A caller abort does not count.
          if (admittedTrial && input.circuits && input.circuitKey && !breakerSettled) { breakerSettled = true; outageRecorded = true; input.circuits.failure(input.circuitKey, { status: null }); }
          send("error", { error: CHAT_TIMEOUT_REPLY, code: "chat_timeout" });
          await finish();
          return;
        }
        await canceled();
      };
      const onAbort = () => {
        void reader?.cancel().catch(() => undefined);
      };
      linked.signal.addEventListener("abort", onAbort);
      try {
        if (linked.signal.aborted) {
          await stopped();
          return;
        }
        const fetchImpl = input.fetchImpl ?? fetch;
        const circuits = input.circuits;
        const circuitKey = input.circuitKey;
        if (circuits && circuitKey) {
          const admitted = circuits.admit(circuitKey);
          admittedTrial = admitted.allowed;
          if (!admitted.allowed) {
            send("error", {
              error: "Grok is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + String(admitted.retryAt ?? "the cooldown") + ".",
              code: "rate_limited",
            });
            await finish();
            return;
          }
        }
        // A local dispatch callback failure before any request leaves this
        // process is not an upstream outage and never reports a dispatch.
        try { input.onDispatch?.(); }
        catch {
          if (input.circuits && input.circuitKey) { breakerSettled = true; input.circuits.success(input.circuitKey); }
          send("error", { error: "The dispatch could not be recorded locally. Nothing was sent.", code: "unknown" });
          await finish();
          return;
        }
        dispatched = true;
        const res = await fetchImpl(input.url ?? PROVIDER_URL, {
          method: "POST",
          redirect: "error",
          signal: linked.signal,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${input.apiKey}` },
          body: JSON.stringify(buildRelayModelBody(input.model, input.messages, input.params ?? {})),
        });
        requestId = res.headers.get("x-request-id");
        if (linked.signal.aborted) {
          await res.body?.cancel().catch(() => undefined);
          await stopped();
          return;
        }
        if (!res.ok || !res.body) {
          if (circuits && circuitKey) {
            // Only an outage status is a breaker failure; a non-retryable refusal
            // (400/401/403/404/422) means Grok answered, so release a half-open lease.
            if (res.status === 408 || res.status === 429 || res.status >= 500) {
              breakerSettled = true;
              outageRecorded = true;
              circuits.failure(circuitKey, { status: res.status, retryAfterHeader: res.status === 429 ? res.headers.get("retry-after") : null });
            } else {
              breakerSettled = true;
              circuits.success(circuitKey);
            }
          }
          const bodyText = await res.text().catch(() => "");
          const authFailed = res.status === 401 || (res.status === 400 && /incorrect api key|invalid api key|invalid_api_key|authentication/i.test(bodyText));
          if (authFailed && input.authFallback) {
            let alt: Awaited<ReturnType<NonNullable<typeof input.authFallback>>>;
            try {
              alt = await input.authFallback();
            } catch {
              // A local fallback failure after a live xAI answer is not an
              // upstream outage: report it without touching the breaker again.
              send("error", { error: "The fallback model could not be reached locally. Nothing was saved as a success.", code: "unknown" });
              await finish();
              return;
            }
            if (alt.ok) {
              send("done", {
                text: alt.text,
                model: alt.model,
                provider: alt.provider,
                usage: null,
                usedIds: input.usedIds,
                requestId: null,
                ...(input.meta ?? {}),
              });
            } else {
              send("error", { error: alt.error, code: "unknown" });
            }
            await finish();
            return;
          }
          const error =
            res.status === 404
              ? "That model is not available. Nothing was saved as a success."
              : `Grok returned ${res.status}. Nothing was saved as a success.`;
          send("error", { error, code: providerErrorCode(res.status) });
          await finish();
          return;
        }
        reader = res.body.getReader();
        if (linked.signal.aborted) {
          await stopped();
          return;
        }
        const decoder = new TextDecoder();
        const feed = createSseFeed();
        while (!linked.signal.aborted) {
          const step = await reader.read();
          if (linked.signal.aborted) break;
          if (step.done) break;
          const pushed = pushSse(feed, decoder.decode(step.value, { stream: true }));
          if (pushed.bad) {
            await reader.cancel().catch(() => undefined);
            // A malformed 2xx stream is a broken answer, not an outage: release any
            // half-open trial lease so the next caller is not blocked by it.
            if (input.circuits && input.circuitKey) { breakerSettled = true; input.circuits.success(input.circuitKey); }
            send("error", { error: "Grok returned a broken stream. Nothing was saved as a success.", code: "invalid_response" });
            await finish();
            return;
          }
          for (const text of pushed.deltas) send("delta", { text });
          if (pushed.done) {
            void reader.cancel().catch(() => undefined);
            break;
          }
        }
        if (linked.signal.aborted) {
          await stopped();
          return;
        }
        const tail = pushSse(feed, decoder.decode() + "\n");
        if (tail.bad || !feed.text.trim()) {
          if (input.circuits && input.circuitKey) { breakerSettled = true; input.circuits.success(input.circuitKey); }
          send("error", {
            error: tail.bad ? "Grok returned a broken stream. Nothing was saved as a success." : "Grok returned an empty reply.",
            code: "invalid_response",
          });
          await finish();
          return;
        }
        const usage: ModelUsage | null = feed.usage;
        if (circuits && circuitKey) { breakerSettled = true; circuits.success(circuitKey); }
        send("done", {
          text: feed.text.trim(),
          model: reportedModel(feed.model),
          provider: "xAI",
          usage,
          usedIds: input.usedIds,
          requestId: res.headers.get("x-request-id"),
          ...(input.meta ?? {}),
        });
        await finish(true);
      } catch (caught) {
        if (linked.signal.aborted) await stopped();
        else {
          if (input.circuits && input.circuitKey && !breakerSettled) { breakerSettled = true; outageRecorded = true; input.circuits.failure(input.circuitKey, { status: null }); }
          // Network / mid-stream drop — never mislabel as a turn timeout.
          const msg = caught instanceof Error ? caught.message : "";
          void msg;
          send("error", { error: CHAT_DISCONNECT_REPLY, code: "network_failure" });
          await finish();
        }
      } finally {
        linked.signal.removeEventListener("abort", onAbort);
      }
    },
    async cancel() {
      stopPing();
      linked.abort();
      try {
        await reader?.cancel();
      } catch {
        /* already released */
      }
      closed = true;
      linked.stop();
      await settle(false);
    },
  });

  return new Response(stream, {
    headers: { ...SSE_HEADERS, "x-content-type-options": "nosniff" },
  });
}
