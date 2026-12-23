import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createXaiLiveBrainAdapter, DEFAULT_XAI_MODEL } from "./ai-hub-live-adapter.ts";

const baseTask = {
  ownerId: "owner-a",
  id: "probe-1",
  taskType: "read",
  prompt: "Reply with OK.",
  riskTier: "low" as const,
  sessionId: "build-acceptance",
  policyVersion: 1,
};

describe("createXaiLiveBrainAdapter", () => {
  it("fails closed with dispatched: false when no API key is configured", async () => {
    let called = false;
    const adapter = createXaiLiveBrainAdapter({
      apiKey: "",
      fetchImpl: async () => {
        called = true;
        throw new Error("must not call fetch without a key");
      },
    });
    const probe = await adapter.probe();
    assert.equal(probe.reachable, false);
    const result = await adapter.dispatch(baseTask);
    assert.equal(called, false);
    assert.equal(result.ok, false);
    assert.equal(result.dispatched, false);
    assert.equal(result.failureType, "auth-expired");
    assert.equal(adapter.lastProof()?.verified, false);
  });

  it("refuses non-HTTPS endpoints before sending credentials", async () => {
    let called = false;
    const adapter = createXaiLiveBrainAdapter({
      apiKey: "xai-secret-do-not-leak",
      endpoint: "http://api.x.ai/v1/chat/completions",
      fetchImpl: async () => {
        called = true;
        throw new Error("must not send key over http");
      },
    });
    const result = await adapter.dispatch(baseTask);
    assert.equal(called, false);
    assert.equal(result.ok, false);
    assert.equal(result.dispatched, false);
    assert.match(adapter.lastProof()?.reason ?? "", /HTTPS/);
    assert.doesNotMatch(JSON.stringify(adapter.lastProof()), /xai-secret-do-not-leak/);
  });

  it("records a verified liveReplyProof on a valid 200 completion without leaking the key", async () => {
    const adapter = createXaiLiveBrainAdapter({
      apiKey: "xai-secret-do-not-leak",
      fetchImpl: async (url, init) => {
        assert.equal(String(url), "https://api.x.ai/v1/chat/completions");
        const headers = init?.headers as Record<string, string>;
        assert.equal(headers.authorization, "Bearer xai-secret-do-not-leak");
        const body = JSON.parse(String(init?.body)) as { max_tokens: number; stream: boolean };
        assert.equal(body.max_tokens, 24);
        assert.equal(body.stream, false);
        return Response.json({
          model: DEFAULT_XAI_MODEL,
          choices: [{ message: { content: "  OK  — Grok alive  " } }],
        });
      },
    });
    const result = await adapter.dispatch(baseTask);
    assert.equal(result.ok, true);
    assert.equal(result.dispatched, true);
    assert.equal(result.httpStatus, 200);
    const proof = adapter.lastProof();
    assert.equal(proof?.verified, true);
    assert.equal(proof?.provider, "grok");
    assert.equal(proof?.model, DEFAULT_XAI_MODEL);
    assert.equal(proof?.preview, "OK — Grok alive");
    assert.doesNotMatch(JSON.stringify(proof), /xai-secret-do-not-leak/);
  });

  it("caps live Grok response bytes while streaming and cancels an oversized body", async () => {
    let canceled = false;
    let reads = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++;
        controller.enqueue(new Uint8Array(reads === 1 ? 1_000_000 : 1));
        if (reads === 2) controller.enqueue(new Uint8Array(100_000));
      },
      cancel() { canceled = true; },
    });
    const adapter = createXaiLiveBrainAdapter({ apiKey: "xai-secret", fetchImpl: async () => new Response(stream, { status: 200 }) });
    const result = await adapter.dispatch(baseTask);
    assert.equal(result.ok, false);
    assert.equal(result.dispatched, true);
    assert.equal(result.failureType, "dom-break");
    assert.equal(reads, 2);
    assert.equal(canceled, true);
    assert.match(adapter.lastProof()?.reason ?? "", /size limit/i);
  });

  it("classifies 401 and 429 failures honestly and leaves proof unverified", async () => {
    for (const [status, expected] of [[401, "auth-expired"], [429, "cap-hit"]] as const) {
      const adapter = createXaiLiveBrainAdapter({
        apiKey: "xai-secret",
        fetchImpl: async () => new Response("denied", { status }),
      });
      const result = await adapter.dispatch(baseTask);
      assert.equal(result.ok, false);
      assert.equal(result.httpStatus, status);
      assert.equal(result.failureType, expected);
      assert.equal(adapter.lastProof()?.verified, false);
    }
  });

  it("classifies a normalized 2xx response-body timeout as an outage, not a DOM break", async () => {
    const adapter = createXaiLiveBrainAdapter({
      apiKey: "xai-secret",
      timeoutMs: 1_000,
      fetchImpl: async (_url, init) => {
        const signal = init?.signal as AbortSignal;
        return {
          ok: true,
          status: 200,
          json: () => new Promise((_resolve, reject) => {
            if (signal.aborted) reject(new TypeError("The response stream was aborted."));
            else signal.addEventListener("abort", () => reject(new TypeError("The response stream was aborted.")), { once: true });
          }),
        } as unknown as Response;
      },
    });
    const result = await adapter.dispatch(baseTask);
    assert.equal(result.ok, false);
    assert.equal(result.dispatched, true);
    assert.equal(result.httpStatus, 200);
    assert.equal(result.failureType, "outage");
    assert.match(adapter.lastProof()?.reason ?? "", /timed out.*reading the response/i);
  });

  it("does not classify a caller-aborted 2xx body read as a provider outage", async () => {
    const caller = new AbortController();
    const adapter = createXaiLiveBrainAdapter({
      apiKey: "xai-secret",
      fetchImpl: async (_url, init) => {
        const signal = init?.signal as AbortSignal;
        return {
          ok: true,
          status: 200,
          json: () => new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new TypeError("The response stream was aborted.")), { once: true });
            setImmediate(() => caller.abort(new Error("caller canceled probe")));
          }),
        } as unknown as Response;
      },
    });
    const result = await adapter.dispatch({ ...baseTask, signal: caller.signal });
    assert.equal(result.ok, false);
    assert.equal(result.dispatched, true);
    assert.equal(result.failureType, "unknown", "caller cancellation is neither a provider outage nor a malformed reply");
    assert.match(adapter.lastProof()?.reason ?? "", /canceled by its caller/i);
  });

  it("rejects empty assistant text and malformed JSON as dom-break failures", async () => {
    const empty = createXaiLiveBrainAdapter({
      apiKey: "xai-secret",
      fetchImpl: async () => Response.json({ model: DEFAULT_XAI_MODEL, choices: [{ message: { content: "   " } }] }),
    });
    assert.equal((await empty.dispatch(baseTask)).failureType, "dom-break");
    assert.equal(empty.lastProof()?.verified, false);

    const badJson = createXaiLiveBrainAdapter({
      apiKey: "xai-secret",
      fetchImpl: async () => new Response("not-json", { status: 200 }),
    });
    assert.equal((await badJson.dispatch(baseTask)).failureType, "dom-break");
    assert.equal(badJson.lastProof()?.verified, false);
  });
});
