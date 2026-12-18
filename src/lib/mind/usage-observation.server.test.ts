import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildRuntimeUsage, observeBuildRuntime } from "./usage-observation.server.ts";
import type { UsageReceipt } from "./usage-ledger.ts";

describe("usage-observation.server honesty and telemetry safety", () => {
  it("never fabricates provider identity, model, tokens, or billing in runtime usage receipts", () => {
    const receipt = buildRuntimeUsage({
      operationId: "op-123",
      at: "2026-12-16T00:00:00.000Z",
      state: "running",
      started: true,
    });
    assert.equal(receipt.provider, "unknown");
    assert.equal(receipt.model, "unknown");
    assert.equal(receipt.promptTokens, null);
    assert.equal(receipt.completionTokens, null);
    assert.equal(receipt.outcome, "unconfirmed");
    assert.equal(receipt.providerDispatch, "unknown");

    const unsent = buildRuntimeUsage({
      operationId: "op-124",
      at: "2026-12-16T00:00:00.000Z",
      started: false,
    });
    assert.equal(unsent.providerDispatch, "not_sent");
  });

  it("records running then final state, records failed on throw, and swallows recorder errors", async () => {
    const events: Array<{ ownerId: string; state?: string }> = [];
    const okResult = await observeBuildRuntime({
      ownerId: "owner-a",
      operationId: "op-ok",
      run: async () => "done",
      state: () => "completed",
      record: async (ownerId: string, receipt: UsageReceipt) => {
        events.push({ ownerId, state: receipt.executionState });
      },
    });
    assert.equal(okResult, "done");
    assert.deepEqual(events, [
      { ownerId: "owner-a", state: "running" },
      { ownerId: "owner-a", state: "completed" },
    ]);

    const failEvents: Array<string | undefined> = [];
    await assert.rejects(
      () => observeBuildRuntime({
        ownerId: "owner-a",
        operationId: "op-fail",
        run: async () => { throw new Error("boom"); },
        state: () => "completed",
        record: async (_ownerId, receipt) => { failEvents.push(receipt.executionState); },
      }),
      /boom/,
    );
    assert.deepEqual(failEvents, ["running", "failed"]);

    const resilient = await observeBuildRuntime({
      ownerId: "owner-a",
      operationId: "op-telemetry-down",
      run: async () => 42,
      state: () => "completed",
      record: async () => { throw new Error("telemetry outage"); },
    });
    assert.equal(resilient, 42);
  });
});
