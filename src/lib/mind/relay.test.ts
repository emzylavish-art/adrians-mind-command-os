import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decide } from "./policy.ts";
import { chipLabelForTier, resolveModelTier } from "./model-tiers.ts";
import { buildRelayModelBody, CHAT_DISCONNECT_REPLY, relayModelStream, STOPPED_REPLY } from "./relay.ts";
import { CHAT_TIMEOUT_REPLY } from "./turn-timeouts.ts";
import { pullMindEvents } from "./stream.ts";

const encoder = new TextEncoder();

async function readAll(response: Response) {
  assert.ok(response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    raw += decoder.decode(step.value);
  }
  return raw;
}

describe("provider relay", () => {
  it("forwards a finished stream and does not cancel the provider", async () => {
    const incoming = new AbortController();
    let seen: AbortSignal | undefined;
    let canceled = false;
    const response = relayModelStream({
      apiKey: "test-key",
      model: "grok-4.5",
      messages: [{ role: "user", content: "Hi" }],
      usedIds: ["n1"],
      requestSignal: incoming.signal,
      timeoutMs: 5_000,
      fetchImpl: async (_url, init) => {
        seen = init?.signal ?? undefined;
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("authorization"), "Bearer test-key");
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"model":"upstream-revision","choices":[{"delta":{"content":"Hel"}}]}\n'));
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"lo"}}]}\n'));
              controller.enqueue(encoder.encode("data: [DONE]\n"));
              controller.close();
            },
            cancel() {
              canceled = true;
            },
          }),
          { status: 200, headers: { "x-request-id": "req-1" } },
        );
      },
    });
    const raw = await readAll(response);
    assert.equal(seen?.aborted, false);
    assert.equal(canceled, false);
    assert.equal(raw.includes("event: canceled"), false);
    const done = pullMindEvents(raw).events.find((event) => event.event === "done");
    assert.equal(done?.event, "done");
    if (done?.event === "done") {
      assert.equal(done.text, "Hello");
      assert.equal(done.model, "upstream-revision");
      assert.deepEqual(done.usedIds, ["n1"]);
    }
  });

  it("aborts the provider request when the caller cancels and does not finish the reply", async () => {
    const incoming = new AbortController();
    let providerSignal: AbortSignal | undefined;
    let readerCanceled = false;
    const response = relayModelStream({
      apiKey: "test-key",
      model: "grok-4.5",
      messages: [{ role: "user", content: "Hi" }],
      usedIds: [],
      requestSignal: incoming.signal,
      timeoutMs: 10_000,
      fetchImpl: async (_url, init) => {
        providerSignal = init?.signal ?? undefined;
        const signal = providerSignal;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'));
            },
            pull() {
              return new Promise<void>((resolve) => {
                if (!signal || signal.aborted) resolve();
                else signal.addEventListener("abort", () => resolve(), { once: true });
              });
            },
            cancel() {
              readerCanceled = true;
            },
          }),
          { status: 200 },
        );
      },
    });
    assert.ok(response.body);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    assert.match(decoder.decode(first.value), /Hi/);
    incoming.abort();
    let raw = decoder.decode(first.value);
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      raw += decoder.decode(step.value);
    }
    assert.equal(providerSignal?.aborted, true);
    assert.equal(readerCanceled, true);
    assert.match(raw, /event: canceled/);
    assert.equal(raw.includes("event: done"), false);
    const canceled = pullMindEvents(raw).events.find((event) => event.event === "canceled");
    assert.equal(canceled?.event, "canceled");
    if (canceled?.event === "canceled") assert.equal(canceled.error, STOPPED_REPLY);
  });

  it("aborts the provider when the response reader is canceled", async () => {
    const incoming = new AbortController();
    let providerSignal: AbortSignal | undefined;
    const response = relayModelStream({
      apiKey: "test-key",
      model: "grok-4.5",
      messages: [{ role: "user", content: "Hi" }],
      usedIds: [],
      requestSignal: incoming.signal,
      timeoutMs: 10_000,
      fetchImpl: async (_url, init) => {
        providerSignal = init?.signal ?? undefined;
        const signal = providerSignal;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'));
            },
            pull() {
              return new Promise<void>((resolve) => {
                if (!signal || signal.aborted) resolve();
                else signal.addEventListener("abort", () => resolve(), { once: true });
              });
            },
          }),
          { status: 200 },
        );
      },
    });
    assert.ok(response.body);
    const reader = response.body.getReader();
    await reader.read();
    await reader.cancel();
    assert.equal(providerSignal?.aborted, true);
  });

  it("reports a provider failure without a finished reply", async () => {
    const response = relayModelStream({
      apiKey: "test-key",
      model: "grok-4.5",
      messages: [{ role: "user", content: "Hi" }],
      usedIds: [],
      requestSignal: new AbortController().signal,
      timeoutMs: 5_000,
      fetchImpl: async () => new Response("no", { status: 503 }),
    });
    const raw = await readAll(response);
    assert.match(raw, /event: error/);
    assert.match(raw, /503/);
    assert.equal(raw.includes("event: done"), false);
  });

  it("keeps emergency stop separate from stopping one reply", () => {
    assert.equal(decide({ autonomy: "ask", kind: "chat", halted: true, approvalToken: null, expectedToken: null }).decision, "deny");
    assert.equal(STOPPED_REPLY.includes("Emergency stop"), false);
  });
});


describe("relay model body follows model tiers", () => {
  it("emits a different model id for each concrete tier in the provider JSON", async () => {
    const seen = new Set<string>();
    for (const tier of ["Fast", "Expert", "Heavy", "Build"] as const) {
      const resolved = resolveModelTier(tier, "probe", {});
      const captured: { body: { model?: string } | null } = { body: null };
      const response = relayModelStream({
        apiKey: "test-key",
        model: resolved.model,
        messages: [{ role: "user", content: "probe" }],
        usedIds: [],
        requestSignal: new AbortController().signal,
        params: {
          temperature: resolved.params.temperature,
          max_tokens: resolved.params.max_tokens,
          reasoning_effort: resolved.params.reasoning_effort,
        },
        meta: { modelTier: resolved.selected, resolvedTier: resolved.resolved, tierReason: resolved.reason },
        fetchImpl: async (_url, init) => {
          captured.body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n'));
                controller.enqueue(new TextEncoder().encode("data: [DONE]\n"));
                controller.close();
              },
            }),
            { status: 200 },
          );
        },
      });
      await response.text();
      assert.equal(captured.body?.model, resolved.model);
      seen.add(String(captured.body?.model));
      const fields = buildRelayModelBody(resolved.model, [{ role: "user", content: "probe" }], {
        temperature: resolved.params.temperature,
        max_tokens: resolved.params.max_tokens,
        reasoning_effort: resolved.params.reasoning_effort,
      });
      assert.equal(fields.model, resolved.model);
    }
    assert.equal(seen.size, 4);
  });
});

describe("relay multimodal body", () => {
  it("passes content part arrays through to the provider JSON", () => {
    const parts = [
      { type: "text" as const, text: "what color?" },
      { type: "image_url" as const, image_url: { url: "data:image/png;base64,aa" } },
    ];
    const body = buildRelayModelBody("grok-4.5", [{ role: "user", content: parts }], { temperature: 0, max_tokens: 16 });
    assert.deepEqual(body.messages, [{ role: "user", content: parts }]);
  });
});



describe("relay disconnect vs timeout", () => {
  it("mid-stream provider disconnect is not labeled as a timeout", async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"part"}}]}\n\n'));
        queueMicrotask(() => controller.error(new TypeError("terminated")));
      },
    });
    const raw = await readAll(
      relayModelStream({
        apiKey: "test-key",
        model: "grok-4.5",
        messages: [{ role: "user", content: "hi" }],
        usedIds: [],
        requestSignal: new AbortController().signal,
        timeoutMs: 5_000,
        fetchImpl: (async () => new Response(body, { status: 200 })) as typeof fetch,
      }),
    );
    assert.equal(raw.includes("event: done"), false);
    assert.equal(raw.includes(CHAT_TIMEOUT_REPLY), false);
    assert.match(raw, /Connection to the model dropped/);
    assert.equal(raw.includes(CHAT_DISCONNECT_REPLY), true);
  });

  it("a network failure before any reply is not a timeout and never echoes the key", async () => {
    const secret = "xai-SUPERSECRET-0123456789abcdef";
    const raw = await readAll(
      relayModelStream({
        apiKey: secret,
        model: "grok-4.5",
        messages: [{ role: "user", content: "hi" }],
        usedIds: [],
        requestSignal: new AbortController().signal,
        timeoutMs: 5_000,
        fetchImpl: (async () => {
          throw new TypeError(`fetch failed Authorization: Bearer ${secret}`);
        }) as typeof fetch,
      }),
    );
    assert.equal(raw.includes(CHAT_TIMEOUT_REPLY), false);
    assert.equal(raw.includes(CHAT_DISCONNECT_REPLY), true);
    assert.equal(raw.includes(secret), false);
    assert.match(raw, /Connection to the model dropped|could not be reached/i);
  });
});


describe("nonexistent model id fails closed", () => {
  it("provider 404 never emits done and never advertises the missing model on the chip path", async () => {
    const missing = "grok-not-a-real-model-xyz";
    const raw = await readAll(
      relayModelStream({
        apiKey: "test-key",
        model: missing,
        messages: [{ role: "user", content: "hi" }],
        usedIds: [],
        requestSignal: new AbortController().signal,
        timeoutMs: 5_000,
        fetchImpl: (async () => new Response("no such model", { status: 404 })) as typeof fetch,
      }),
    );
    assert.equal(raw.includes("event: done"), false);
    assert.match(raw, /event: error/);
    assert.match(raw, /That model is not available/);
    // Chip lastModel comes from done.model — with no done, the missing id must not be confirmed.
    const events = pullMindEvents(raw).events;
    assert.equal(events.some((event) => event.event === "done"), false);
    const err = events.find((event) => event.event === "error");
    assert.equal(err?.event, "error");
    if (err?.event === "error") {
      assert.equal(err.error.includes(missing), false, "error must not echo the missing model as if it answered");
    }
    // Even if a caller mistakenly passed the requested id as lastModel, honesty requires
    // not treating a failed turn as a confirmed answer — no done means chip keeps prior/empty.
    const label = chipLabelForTier({ selected: "Heavy", lastModel: null });
    assert.equal(label.includes(missing), false);
    assert.equal(label, "Heavy");
  });
});

describe("provider relay circuit breaker", () => {
  it("refuses without calling the provider while the breaker is open, and closes on a healthy reply", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 4_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = "owner:relay-owner:grok";
    let calls = 0;
    const failing = (async () => { calls += 1; return new Response("down", { status: 503 }); }) as typeof fetch;
    for (let i = 0; i < 2; i += 1) {
      const raw = await readAll(relayModelStream({
        apiKey: "k", model: "grok-4.5", messages: [{ role: "user", content: "hi" }], usedIds: [],
        requestSignal: new AbortController().signal, timeoutMs: 5_000, fetchImpl: failing,
        circuits, circuitKey: key,
      }));
      assert.match(raw, /event: error/);
    }
    assert.equal(circuits.snapshot(key)?.state, "open");
    const before = calls;
    const paused = await readAll(relayModelStream({
      apiKey: "k", model: "grok-4.5", messages: [{ role: "user", content: "hi" }], usedIds: [],
      requestSignal: new AbortController().signal, timeoutMs: 5_000, fetchImpl: failing,
      circuits, circuitKey: key,
    }));
    assert.match(paused, /Grok is paused after repeated upstream failures/);
    assert.equal(calls, before, "no provider request while the breaker is open");
    clock += 6_000;
    const healthy = await readAll(relayModelStream({
      apiKey: "k", model: "grok-4.5", messages: [{ role: "user", content: "hi" }], usedIds: [],
      requestSignal: new AbortController().signal, timeoutMs: 5_000, circuits, circuitKey: key,
      fetchImpl: (async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n'));
          controller.enqueue(encoder.encode("data: [DONE]\n"));
          controller.close();
        },
      }), { status: 200 })) as typeof fetch,
    }));
    assert.match(healthy, /event: done/);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });

  it("an empty reply and a 404 model refusal each resolve a half-open relay trial", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 9_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:relay-trial:grok";
    const base = { apiKey: "k", model: "grok-4.5", messages: [{ role: "user", content: "hi" }], usedIds: [], requestSignal: new AbortController().signal, timeoutMs: 5_000, circuits, circuitKey: key };
    const failing = (async () => new Response("down", { status: 503 })) as typeof fetch;
    await readAll(relayModelStream({ ...base, fetchImpl: failing }));
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    const missingModel = (async () => new Response("{}", { status: 404 })) as typeof fetch;
    await readAll(relayModelStream({ ...base, fetchImpl: missingModel }));
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 404 model refusal is an answer, not an outage");
    await readAll(relayModelStream({ ...base, fetchImpl: failing }));
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    const empty = (async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode("data: [DONE]\n"));
        controller.close();
      },
    }), { status: 200 })) as typeof fetch;
    await readAll(relayModelStream({ ...base, fetchImpl: empty }));
    assert.equal(circuits.snapshot(key)?.state, "closed", "an empty 2xx reply is not an outage");

    // A caller stop after dispatch is not an outage and must release a trial lease.
    await readAll(relayModelStream({ ...base, fetchImpl: failing }));
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    const controller = new AbortController();
    const hanging = (async () => new Response(new ReadableStream({
      start(streamController) {
        streamController.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"par"}}]}\n'));
      },
    }), { status: 200 })) as typeof fetch;
    const rawStream = relayModelStream({ ...base, requestSignal: controller.signal, fetchImpl: hanging });
    const reader = rawStream.body!.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.notEqual(circuits.snapshot(key)?.state, "open", "a caller stop releases the trial lease");
  });

  it("a caller abort before breaker admission leaves an open relay breaker open", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const circuits = new CircuitRegistry({ now: () => 1_000_000, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:relay-pre-admit:grok";
    const base = { apiKey: "k", model: "grok-4.5", messages: [{ role: "user", content: "hi" }], usedIds: [], timeoutMs: 5_000, circuits, circuitKey: key };
    const failing = (async () => new Response("down", { status: 503 })) as typeof fetch;
    await readAll(relayModelStream({ ...base, requestSignal: new AbortController().signal, fetchImpl: failing }));
    assert.equal(circuits.snapshot(key)?.state, "open");
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = (async () => { throw new Error("must not dispatch"); }) as typeof fetch;
    await readAll(relayModelStream({ ...base, requestSignal: controller.signal, fetchImpl }));
    assert.equal(circuits.snapshot(key)?.state, "open", "a pre-admission abort must never settle an open breaker");
  });

  it("a local dispatch callback throw is not an upstream outage and sends nothing", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const circuits = new CircuitRegistry({ now: () => 1_000_000, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:relay-callback:grok";
    let calls = 0;
    let settled: Record<string, unknown> | undefined;
    const raw = await readAll(relayModelStream({
      apiKey: "k", model: "grok-4.5", messages: [{ role: "user", content: "hi" }], usedIds: [],
      requestSignal: new AbortController().signal, timeoutMs: 5_000, circuits, circuitKey: key,
      onDispatch: () => { throw new Error("usage journal unavailable"); },
      onSettled: async (outcome) => { settled = outcome as Record<string, unknown>; },
      fetchImpl: (async () => { calls += 1; return new Response("unexpected"); }) as typeof fetch,
    }));
    assert.equal(calls, 0, "a local callback throw must happen before any provider request");
    assert.match(raw, /event: error/);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a local callback throw is not an outage");
    assert.equal(settled?.dispatched, false);
  });

  it("a local auth-fallback throw after a live 401 answer is not recorded as an outage", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 11_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:relay-fallback:grok";
    const base = { apiKey: "k", model: "grok-4.5", messages: [{ role: "user", content: "hi" }], usedIds: [], requestSignal: new AbortController().signal, timeoutMs: 5_000, circuits, circuitKey: key };
    const failing = (async () => new Response("down", { status: 503 })) as typeof fetch;
    await readAll(relayModelStream({ ...base, fetchImpl: failing }));
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    // xAI answers 401 (a live refusal, breaker resolved as success) and the local
    // fallback throws: the breaker must not be opened again for that local fault.
    const raw = await readAll(relayModelStream({
      ...base, fetchImpl: (async () => new Response("{\"error\":\"invalid api key\"}", { status: 401 })) as typeof fetch,
      authFallback: async () => { throw new Error("local fallback unavailable"); },
    }));
    assert.match(raw, /event: error/);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a local fallback throw after a live 401 is not an outage");
  });

  it("a local done-event serialization throw does not overwrite a recorded relay success", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 12_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:relay-done-throw:grok";
    const base = { apiKey: "k", model: "grok-4.5", messages: [{ role: "user", content: "hi" }], usedIds: [], requestSignal: new AbortController().signal, timeoutMs: 5_000, circuits, circuitKey: key };
    await readAll(relayModelStream({ ...base, fetchImpl: (async () => new Response("down", { status: 503 })) as typeof fetch }));
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    // The provider stream completes, the breaker records success, and the local
    // done-event JSON serialization throws on the way out: the catch must not
    // record an outage over the success that was already recorded.
    const okStream = (async () => new Response(
      "data: {\"choices\":[{\"delta\":{\"content\":\"hello\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":1,\"completion_tokens\":1}}\n\ndata: [DONE]\n\n",
      { status: 200, headers: { "content-type": "text/event-stream" } },
    )) as typeof fetch;
    const raw = await readAll(relayModelStream({
      ...base, fetchImpl: okStream,
      meta: { boom: { toJSON() { throw new Error("local serialization fault"); } } },
    }));
    assert.match(raw, /event: error/);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a local done-event throw must not overwrite the recorded success");
  });
});
