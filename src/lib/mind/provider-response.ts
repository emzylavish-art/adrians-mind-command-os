import { SSE_HEADERS, SSE_PING_INTERVAL_MS, normalizeTurnCallEvidence } from "./stream.ts";
import { normalizeConsultation, type ConsultEvidence } from "./model-consult.ts";
import { providerErrorCode, turnErrorCode } from "./turn-error.ts";
import { collectEnvSecrets, createSseHoldbackRedactor, redactSecretsText, SAFE_MIDSTREAM_ERROR } from "./sse-redact.ts";

/** Relay callback deltas as they arrive. Completion metadata is emitted only after a parsed success. */
export function providerResponse<T extends { ok: boolean; error?: string }>(work: (onDelta: (text: string) => void, signal: AbortSignal) => Promise<T>, done: (result: T) => Record<string, unknown>, signal: AbortSignal): Response {
  const controller = new AbortController(); let closed = false;
  const stop = () => controller.abort(signal.reason); signal.addEventListener("abort", stop, { once: true }); if (signal.aborted) stop();
  const encoder = new TextEncoder();
  const envSecrets = collectEnvSecrets();
  const deltaRedactor = createSseHoldbackRedactor(envSecrets);
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  const stopPing = () => { if (pingTimer !== undefined) { clearInterval(pingTimer); pingTimer = undefined; } };
  return new Response(new ReadableStream<Uint8Array>({
    async start(stream) {
      const send = (event: string, value: unknown) => { if (closed) return; try { stream.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`)); } catch { closed = true; stopPing(); } };
      const flushRedactor = () => {
        const tail = deltaRedactor.flush();
        if (tail && !controller.signal.aborted) send("delta", { text: tail });
      };
      pingTimer = setInterval(() => { if (closed) { stopPing(); return; } try { stream.enqueue(encoder.encode(": ping\n\n")); } catch { stopPing(); } }, SSE_PING_INTERVAL_MS);
      try {
        const result = await work((text) => {
          if (controller.signal.aborted) return;
          const safe = deltaRedactor.push(text);
          if (safe) send("delta", { text: safe });
        }, controller.signal);
        const primary = result as T & { httpStatus?: number; code?: unknown; dispatched?: boolean };
        const { dispatched: _wholeTurn, ...evidence } = normalizeTurnCallEvidence(result);
        if (typeof primary.dispatched === "boolean") evidence.primaryDispatched = primary.dispatched;
        if (controller.signal.aborted) {
          deltaRedactor.flush();
          send("canceled", { error: "Stopped. The unfinished reply was not saved.", code: "user_stopped", ...evidence });
        } else if (result.ok) {
          flushRedactor();
          const donePayload = done(result);
          if (typeof donePayload.text === "string") {
            donePayload.text = redactSecretsText(donePayload.text, envSecrets);
          }
          send("done", donePayload);
        } else {
          flushRedactor();
          const safeErr = result.error ? redactSecretsText(result.error, envSecrets) : "The selected provider did not complete this request.";
          send("error", { error: safeErr, code: providerErrorCode(primary.httpStatus, primary.code), ...evidence });
        }
      }
      catch {
        deltaRedactor.flush();
        send("error", { error: SAFE_MIDSTREAM_ERROR, code: "unknown" });
      }
      finally { stopPing(); signal.removeEventListener("abort", stop); if (!closed) { closed = true; try { stream.close(); } catch { /* already closed */ } } }
    },
    cancel() { deltaRedactor.flush(); stopPing(); closed = true; controller.abort(); signal.removeEventListener("abort", stop); },
  }), { headers: { ...SSE_HEADERS, "x-content-type-options": "nosniff" } });
}

/** Deliver completed helper receipts before starting the primary; a later failure cannot erase their usage. */
export function consultationResponse(work: () => Promise<Response>, completed: ConsultEvidence[], signal: AbortSignal): Response {
  const consultation = normalizeConsultation(completed) ?? [];
  const encoder = new TextEncoder();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let closed = false;
  let stop: (() => void) | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  const stopPing = () => { if (pingTimer !== undefined) { clearInterval(pingTimer); pingTimer = undefined; } };
  return new Response(new ReadableStream<Uint8Array>({
    async start(stream) {
      const send = (name: string, value: unknown) => { if (closed) return; try { stream.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`)); } catch { closed = true; stopPing(); } };
      pingTimer = setInterval(() => { if (closed) { stopPing(); return; } try { stream.enqueue(encoder.encode(": ping\n\n")); } catch { stopPing(); } }, SSE_PING_INTERVAL_MS);
      const finish = () => { stopPing(); if (!closed) { closed = true; if (stop) signal.removeEventListener("abort", stop); try { stream.close(); } catch { /* already closed */ } } };
      stop = () => { send("canceled", { error: "Stopped. The unfinished reply was not saved.", code: "user_stopped", consultation }); void reader?.cancel().catch(() => undefined); finish(); };
      send("consultation", { consultation });
      if (signal.aborted) { stop(); return; }
      signal.addEventListener("abort", stop, { once: true });
      try {
        const response = await work();
        if (closed) { void response.body?.cancel().catch(() => undefined); return; }
        if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) {
          const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
          send("error", {
            error: typeof payload?.error === "string" ? payload.error : "The primary provider did not finish. Completed helper calls remain in usage.",
            ...normalizeTurnCallEvidence(payload), consultation, status: response.status,
            code: turnErrorCode(payload?.code, response.status),
            retryAfter: response.headers.get("retry-after"),
          });
          return;
        }
        if (!response.body) { send("error", { error: "The primary provider returned an empty stream.", code: "invalid_response", consultation }); return; }
        reader = response.body.getReader();
        while (!closed) {
          const next = await reader.read();
          if (next.done) break;
          if (!closed) stream.enqueue(next.value);
        }
      } catch {
        send("error", { error: "The primary connection ended before completion. Completed helper calls remain in usage.", code: "unknown", consultation });
      } finally { finish(); }
    },
    cancel() { stopPing(); closed = true; if (stop) signal.removeEventListener("abort", stop); void reader?.cancel().catch(() => undefined); },
  }), { headers: { ...SSE_HEADERS, "x-content-type-options": "nosniff" } });
}
