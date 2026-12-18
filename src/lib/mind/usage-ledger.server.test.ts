import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import type { UsageReceipt } from "./usage-ledger.ts";
import { deleteUsageBefore, readUsageLedger, trackUsageResponse } from "./usage-ledger.server.ts";

describe("usage-ledger.server honesty and retention guards", () => {
  it("requires exact UTC cutoff confirmation before deleting usage rows", async () => {
    const db = Object.assign(async () => [], { query: async () => [] }) as unknown as Sql;
    await assert.rejects(() => deleteUsageBefore(db, "owner-1", "2025-01-01", "wrong"), /Confirm the exact UTC retention cutoff/);
  });

  it("paginates without clamping offset back to an arbitrary cap", async () => {
    let seenOffset = -1;
    const db = Object.assign(
      async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        seenOffset = Number(values.at(-1));
        return [];
      },
      { query: async () => [] },
    ) as unknown as Sql;
    const page = await readUsageLedger(db, "owner-1", { offset: 50_000, limit: 10 });
    assert.equal(seenOffset, 50_000);
    assert.equal(page.nextOffset, null);
  });

  it("records unconfirmed outcome if an SSE stream closes without terminal done/error event", async () => {
    const recorded: UsageReceipt[] = [];
    const encoder = new TextEncoder();
    const sse = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: token\ndata: {"text":"hi"}\n\n'));
        controller.close();
      },
    });
    const initial: UsageReceipt = {
      id: "op-1/primary",
      operationId: "op-1",
      chatId: "chat-1",
      stage: "primary",
      at: "2026-12-16T00:00:00.000Z",
      outcome: "unconfirmed",
      dispatched: true,
      provider: "xai",
      model: "model unknown",
      requestedModel: "grok-4.7",
      requestId: null,
      promptTokens: null,
      completionTokens: null,
    };
    const tracked = trackUsageResponse(
      new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
      initial,
      async (r) => { recorded.push(r); },
    );
    await tracked.text();
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]!.outcome, "unconfirmed");
  });
});
