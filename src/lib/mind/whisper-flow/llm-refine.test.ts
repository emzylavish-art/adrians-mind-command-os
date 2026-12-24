import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acceptPolishedText, dictationRefineCircuitKey, MAX_REFINE_RESPONSE_BYTES, polishDictationWithXai, WHISPER_FLOW_LLM_REFINE_SYSTEM } from "./llm-refine.ts";
import { CircuitRegistry } from "../integration-resilience.ts";

describe("whisper-flow llm refine", () => {
  it("accepts modest polish and rejects empty or huge expansions", () => {
    assert.equal(acceptPolishedText("hello there", "Hello there.").ok, true);
    assert.equal(acceptPolishedText("hello", "").ok, false);
    const huge = "x".repeat(500);
    assert.equal(acceptPolishedText("hi", huge).ok, false);
  });

  it("posts to xAI chat completions and returns polished text", async () => {
    let seenModel = "";
    const result = await polishDictationWithXai({
      text: "um hello there",
      apiKey: "test-key",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body || "{}")) as {
          model?: string;
          messages?: Array<{ role: string; content: string }>;
        };
        seenModel = body.model || "";
        assert.equal(body.messages?.[0]?.content, WHISPER_FLOW_LLM_REFINE_SYSTEM);
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "Hello there." } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.text, "Hello there.");
    assert.match(seenModel, /grok/i);
  });

  it("honestly skips when the key is missing", async () => {
    const result = await polishDictationWithXai({ text: "hello", apiKey: "" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /Local refinement was kept/);
  });
});

describe("dictation refinement circuit breaker", () => {
  it("refuses while open with no request, counts 5xx only, and closes on an accepted polish", async () => {
    let clock = 12_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    let calls = 0;
    const fetchImpl = (status: number, content?: string) => (async () => {
      calls += 1;
      return new Response(JSON.stringify(status === 200 ? { choices: [{ message: { content } }] } : {}), { status });
    }) as typeof fetch;
    const run = (status: number, content?: string, key = dictationRefineCircuitKey) =>
      polishDictationWithXai({ text: "hello there", apiKey: "synthetic-key", fetchImpl: fetchImpl(status, content), circuits, circuitKey: key });
    // An unreadable 200 body is not an upstream failure.
    const unreadable = await polishDictationWithXai({ text: "hello there", apiKey: "synthetic-key", fetchImpl: (async () => { calls += 1; return new Response("not json", { status: 200 }); }) as typeof fetch, circuits });
    assert.equal(unreadable.ok, false);
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.consecutiveFailures ?? 0, 0);
    assert.equal((await run(503)).ok, false);
    assert.equal((await run(503)).ok, false);
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "open");
    const before = calls;
    const paused = await run(200, "Hello there.");
    assert.equal(paused.ok, false);
    if (!paused.ok) assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, before, "no xAI request while the breaker is open");
    clock += 6_000;
    const recovered = await run(200, "Hello there.");
    assert.equal(recovered.ok, true);
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "closed");
  });
});

describe("dictation refinement half-open trial resolution", () => {
  it("closes the breaker when a 2xx trial has an unreadable or rejected polish", async () => {
    let clock = 20_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const fail = () => polishDictationWithXai({
      text: "hello there", apiKey: "synthetic-key", circuits,
      fetchImpl: (async () => new Response("{}", { status: 503 })) as typeof fetch,
    });
    await fail();
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "open");
    clock += 5_000;
    const unreadable = await polishDictationWithXai({
      text: "hello there", apiKey: "synthetic-key", circuits,
      fetchImpl: (async () => new Response("not json", { status: 200 })) as typeof fetch,
    });
    assert.equal(unreadable.ok, false);
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "closed", "a 2xx answer means the destination is up");

    // A rejected polish (empty content) during a fresh trial also closes the breaker.
    await fail();
    clock += 5_000;
    const rejected = await polishDictationWithXai({
      text: "hello there", apiKey: "synthetic-key", circuits,
      fetchImpl: (async () => new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), { status: 200 })) as typeof fetch,
    });
    assert.equal(rejected.ok, false);
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "closed");

    // A non-retryable refusal (404) also releases the trial lease.
    await fail();
    clock += 5_000;
    const refused = await polishDictationWithXai({
      text: "hello there", apiKey: "synthetic-key", circuits,
      fetchImpl: (async () => new Response("{}", { status: 404 })) as typeof fetch,
    });
    assert.equal(refused.ok, false);
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "closed", "a 404 refusal is a live provider answer");
  });
});

it("cancels oversized xAI refinement bodies and keeps local refinement without outage", async () => {
  let clock = 21_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const fail = () => polishDictationWithXai({ text: "hello there", apiKey: "synthetic-key", circuits,
    fetchImpl: (async () => new Response("{}", { status: 503 })) as typeof fetch });
  await fail();
  assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "open");
  clock += 5_000;
  let reads = 0;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? MAX_REFINE_RESPONSE_BYTES : 1));
    },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  const result = await polishDictationWithXai({ text: "hello there", apiKey: "synthetic-key", circuits,
    fetchImpl: (async () => new Response(stream, { status: 200 })) as typeof fetch });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /size limit.*Local refinement was kept/i);
  assert.equal(reads, 2);
  assert.equal(canceled, true);
  assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "closed", "oversized 2xx is an answered shape defect");
});

describe("llm-refine body-read timeout", () => {
  it("records an outage when the 2xx body read is aborted by the request deadline", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    let clock = 14_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const fail = () => polishDictationWithXai({
      text: "hello there", apiKey: "synthetic-key", circuits,
      fetchImpl: (async () => new Response("{}", { status: 503 })) as typeof fetch,
    });
    const timedOut = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    await fail();
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "open");
    clock += 5_000;
    const result = await polishDictationWithXai({ text: "hello there", apiKey: "synthetic-key", circuits, fetchImpl: timedOut });
    assert.equal(result.ok, false);
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "open", "a body-read timeout must stay an outage");

    clock = Date.parse(circuits.snapshot(dictationRefineCircuitKey)?.openUntil ?? "") + 1;
    const controller = new AbortController();
    const normalizedAbort = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    })) as unknown as typeof fetch;
    const normalized = await polishDictationWithXai({ text: "hello there", apiKey: "synthetic-key", circuits, fetchImpl: normalizedAbort, signal: controller.signal });
    assert.equal(normalized.ok, false);
    if (!normalized.ok) assert.match(normalized.error, /timed out/i);
    assert.equal(circuits.snapshot(dictationRefineCircuitKey)?.state, "open", "normalized timeout must reopen the half-open refinement circuit");
  });
});
