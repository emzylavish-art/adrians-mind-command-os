import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NEMOTRON_MODEL, routeSelectedModel } from "./provider-call.ts";

describe("selected model routing", () => {
  it("returns the OpenRouter Nemotron reply and does not call Grok", async () => {
    const urls: string[] = [];
    const result = await routeSelectedModel({
      id: "nemotron",
      prompt: "Name the routed model.",
      history: [{ role: "assistant", content: "First response" }],
      env: { OPENROUTER_API_KEY: "test-openrouter-key" },
      fetch: async (url, init) => {
        urls.push(url);
        const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string; messages: { content: string }[] };
        assert.equal(body.model, NEMOTRON_MODEL);
        assert.equal(body.messages[0]?.content, "First response");
        assert.match(String((init?.headers as Record<string, string>).authorization), /test-openrouter-key/);
        return { ok: true, status: 200, text: async () => JSON.stringify({ model: "upstream-nemotron-revision", choices: [{ message: { content: "Routed reply from Nemotron." } }] }) };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "Routed reply from Nemotron.");
    assert.equal(result.model, "upstream-nemotron-revision");
    assert.equal(urls.length, 1);
    assert.match(urls[0], /openrouter.ai/);
    assert.equal(urls.some((url) => url.includes("x.ai")), false);
  });

  it("returns the local runner reply and does not call Grok", async () => {
    const result = await routeSelectedModel({
      id: "ollama",
      prompt: "Say local.",
      env: { LOCAL_MODEL_URL: "http://127.0.0.1:9400/generate" },
      fetch: async (url, init) => {
        assert.equal(url, "http://127.0.0.1:9400/generate");
        assert.match(String(init?.body), /Say local/);
        return { ok: true, status: 200, text: async () => JSON.stringify({ text: "Routed reply from the local model." }) };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "Routed reply from the local model.");
    assert.equal(result.model, "model unknown");
  });

  it("refuses a missing runner without substituting Grok", async () => {
    let called = false;
    const missing = await routeSelectedModel({
      id: "nemotron",
      prompt: "hello",
      env: {},
      fetch: async () => { called = true; return { ok: true, status: 200, text: async () => "nope" }; },
    });
    assert.equal(called, false);
    assert.equal(missing.ok, false);
    assert.match(missing.error, /Grok was not substituted/);
    const local = await routeSelectedModel({
      id: "ollama",
      prompt: "hello",
      env: {},
      fetch: async () => { called = true; return { ok: true, status: 200, text: async () => "nope" }; },
    });
    assert.equal(called, false);
    assert.match(local.error, /Grok was not substituted/);
  });
});

describe("local runner breaker", () => {
  it("refuses a paused local runner before any fetch and recovers after cooldown", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let now = 5_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:local-owner:ollama";
    let calls = 0;
    const env = { LOCAL_MODEL_URL: "http://127.0.0.1:9400/api/generate" };
    const failing = await routeSelectedModel({ id: "ollama", prompt: "hi", env, circuits, circuitKey: key, now: () => now,
      fetch: async () => { calls++; return { ok: false, status: 503, text: async () => "", headers: new Headers() }; } });
    assert.equal(failing.ok, false);
    assert.equal(failing.dispatched, true);
    assert.equal(circuits.snapshot(key)?.state, "open", "a 503 records a local-runner outage");
    const paused = await routeSelectedModel({ id: "ollama", prompt: "hi", env, circuits, circuitKey: key, now: () => now,
      fetch: async () => { calls++; return { ok: true, status: 200, text: async () => JSON.stringify({ response: "hi" }) }; } });
    assert.equal(paused.ok, false);
    assert.equal(paused.dispatched, false);
    assert.equal(calls, 1, "the open breaker makes no second fetch");
    assert.match(paused.error, /paused after repeated upstream failures/);
    now += 6_000;
    const recovered = await routeSelectedModel({ id: "ollama", prompt: "hi", env, circuits, circuitKey: key, now: () => now,
      fetch: async () => { calls++; return { ok: true, status: 200, text: async () => JSON.stringify({ response: "hello back" }) }; } });
    assert.equal(recovered.ok, true);
    assert.equal(calls, 2);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });

  it("a non-retryable local refusal resolves a half-open local-runner trial", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let now = 6_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:local-owner:ollama";
    const env = { LOCAL_MODEL_URL: "http://127.0.0.1:9400/api/generate" };
    await routeSelectedModel({ id: "ollama", prompt: "hi", env, circuits, circuitKey: key, now: () => now,
      fetch: async () => { throw new Error("runner down"); } });
    assert.equal(circuits.snapshot(key)?.state, "open");
    now += 6_000;
    const refused = await routeSelectedModel({ id: "ollama", prompt: "hi", env, circuits, circuitKey: key, now: () => now,
      fetch: async () => ({ ok: false, status: 400, text: async () => "", headers: new Headers() }) });
    assert.equal(refused.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 400 refusal means the runner answered");
  });

  it("a local dispatch callback throw on the ollama route is not an outage and reports dispatched false", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const now = 9_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:cb-local-owner:ollama";
    const env = { LOCAL_MODEL_URL: "http://127.0.0.1:9400/api/generate" };
    let calls = 0;
    const refused = await routeSelectedModel({ id: "ollama", prompt: "hi", env, circuits, circuitKey: key, now: () => now,
      onDispatch: () => { throw new Error("usage journal unavailable"); },
      fetch: async () => { calls++; return { ok: true, status: 200, text: async () => JSON.stringify({ response: "hi" }) }; } });
    assert.equal(refused.ok, false);
    assert.equal(refused.dispatched, false, "nothing reached the local runner");
    assert.equal(calls, 0, "a local callback throw must happen before any request");
    assert.equal(circuits.snapshot(key)?.state, "closed", "a local callback throw is not an outage");
  });
});
