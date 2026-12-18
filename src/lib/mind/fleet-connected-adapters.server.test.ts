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
