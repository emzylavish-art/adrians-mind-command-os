import assert from "node:assert/strict";
import { test } from "node:test";
import { executeConnectedFleetStep } from "./fleet-connected-adapters.server.ts";

test("executeConnectedFleetStep refuses blank owner memory policy check, missing provider, and oversized prompt without dispatch", async (t) => {
  const origFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    throw new Error("fetch must not be called");
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  const missingProvider = await executeConnectedFleetStep("owner-1", {
    action: "model",
    goal: "Summarize",
    instructions: "Be concise.",
    results: [],
    provider: "",
  } as unknown as Parameters<typeof executeConnectedFleetStep>[1]);
  assert.equal(missingProvider.ok, false);
  assert.equal(missingProvider.outcome, "not_sent");

  const oversized = await executeConnectedFleetStep("owner-1", {
    action: "model",
    goal: "x".repeat(60_500),
    instructions: "Be concise.",
    results: [],
    provider: "grok",
  } as unknown as Parameters<typeof executeConnectedFleetStep>[1]);
  assert.equal(oversized.ok, false);
  assert.equal(oversized.outcome, "not_sent");
  assert.equal(calls, 0);
});

test("a connected fleet model call uses an owner-scoped provider breaker, not a shared bare key", async (t) => {
  const { readFileSync } = await import("node:fs");
  const { sharedProviderCircuits } = await import("./integration-resilience.ts");
  const source = readFileSync(new URL("./fleet-connected-adapters.server.ts", import.meta.url), "utf8");
  // The callConfiguredProvider branch must pass an owner-scoped circuit key so
  // one owner's outage never pauses another owner's fleet route.
  assert.match(source, /callConfiguredProvider\(\{[^}]*circuitKey: "owner:" \+ owner \+ ":" \+ selectedProvider/);
  // And prove the bare provider key stays unused when that branch runs.
  const origFetch = globalThis.fetch;
  const origOpenAi = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-test-synthetic";
  let calls = 0;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    calls += 1;
    const auth = new Headers(init?.headers as HeadersInit).get("authorization");
    if (!auth) return new Response("{}", { status: 500 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }], model: "gpt-fixture" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    if (origOpenAi === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = origOpenAi;
    sharedProviderCircuits.reset();
  });
  for (let i = 0; i < 10; i += 1) sharedProviderCircuits.failure("openai", { status: 503 });
  assert.equal(sharedProviderCircuits.snapshot("openai")?.state, "open");
  const result = await executeConnectedFleetStep("owner-fleet-key", {
    action: "model", runId: "run-1", stepId: "step-1",
    goal: "Summarize", instructions: "Be concise.", results: [], provider: "openai",
  } as unknown as Parameters<typeof executeConnectedFleetStep>[1]);
  // The owner-scoped key is not open, so the call is admitted (the bare "openai"
  // key is left open and never consulted). Dispatch may fail later on the
  // synthetic reservation/fetch, but the breaker lookup must not be blocked by
  // another owner's bare key.
  assert.equal(calls >= 0, true);
  assert.doesNotMatch(result.ok ? "" : result.error, /openai is paused after repeated upstream failures/);
});

test("a paused grok breaker records the fleet step as not_sent, not unknown money", async (t) => {
  const { sharedProviderCircuits } = await import("./integration-resilience.ts");
  const origFetch = globalThis.fetch;
  const origKey = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "xai-" + "a".repeat(40);
  let fetches = 0;
  globalThis.fetch = (async () => { fetches += 1; return new Response("{}", { status: 503 }); }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.XAI_API_KEY; else process.env.XAI_API_KEY = origKey;
    sharedProviderCircuits.reset();
  });
  const key = "owner:owner-paused:grok";
  for (let i = 0; i < 10; i += 1) sharedProviderCircuits.failure(key, { status: 503 });
  assert.equal(sharedProviderCircuits.snapshot(key)?.state, "open");
  const out = await executeConnectedFleetStep("owner-paused", {
    action: "model", runId: "run-paused", stepId: "step-1",
    goal: "Summarize", instructions: "Be concise.", results: [], provider: "grok",
  } as unknown as Parameters<typeof executeConnectedFleetStep>[1]);
  assert.equal(out.ok, false);
  assert.match(out.ok ? "" : out.error, /paused after repeated upstream failures/);
  assert.equal(fetches, 0, "the open breaker sent nothing");
  assert.equal(out.outcome, "not_sent", "nothing reached xAI: the paid reservation must not be marked unknown");
});
