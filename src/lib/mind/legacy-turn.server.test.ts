import assert from "node:assert/strict";
import { test } from "node:test";
import { completeLegacyModelReply, type LegacyPreparedTurn } from "./legacy-turn.server.ts";

function baseTurn(overrides: Partial<LegacyPreparedTurn> = {}): LegacyPreparedTurn {
  return {
    assembled: { messages: [{ role: "user", content: "hello" }], usedIds: [] },
    memory: "off",
    model: "grok-4.5",
    modelTier: {
      selected: "Fast",
      resolved: "Fast",
      model: "grok-4.5",
      reason: "test",
      params: { temperature: 0.2, max_tokens: 128, reasoning_effort: "low" },
    },
    userId: "owner-1",
    ...overrides,
  };
}

test("completeLegacyModelReply refuses blank userId before invoking halt dependency", async () => {
  let haltCalls = 0;
  let fetchCalls = 0;
  const result = await completeLegacyModelReply(baseTurn({ userId: "   " }), {
    halt: async () => { haltCalls++; return "off"; },
    fetchImpl: async () => { fetchCalls++; throw new Error("must not call"); },
  });
  assert.equal(result.ok, false);
  assert.equal("dispatched" in result && result.dispatched, false);
  assert.equal(haltCalls, 0);
  assert.equal(fetchCalls, 0);
});

test("completeLegacyModelReply refuses halted or unknown stop state before dispatch", async () => {
  let fetchCalls = 0;
  const halted = await completeLegacyModelReply(baseTurn(), {
    halt: async () => "on",
    fetchImpl: async () => { fetchCalls++; throw new Error("must not call"); },
  });
  const unknown = await completeLegacyModelReply(baseTurn(), {
    halt: async () => "unknown",
    fetchImpl: async () => { fetchCalls++; throw new Error("must not call"); },
  });
  assert.equal(halted.ok, false);
  assert.equal("dispatched" in halted && halted.dispatched, false);
  assert.equal(unknown.ok, false);
  assert.equal("dispatched" in unknown && unknown.dispatched, false);
  assert.equal(fetchCalls, 0);
});
