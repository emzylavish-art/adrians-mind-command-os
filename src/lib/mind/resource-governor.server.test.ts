import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reserveResourceOperation, saveResourcePolicy, settleResourceOperation } from "./resource-governor.server.ts";
import type { Sql } from "../db.ts";

describe("resource-governor.server bounds and fail-closed guarantees", () => {
  it("rejects negative, NaN, and non-integer token estimates before touching the database", async () => {
    const unusedDb = {
      query: async () => { throw new Error("must not query on invalid token counts"); },
      transaction: async () => { throw new Error("must not transact on invalid token counts"); },
    } as unknown as Sql;

    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      await assert.rejects(
        () => reserveResourceOperation({
          owner: "owner-a",
          taskId: "task-1",
          provider: "grok",
          model: "test",
          free: true,
          inputTokens: bad,
          outputTokens: 100,
          db: unusedDb,
        }),
        /Invalid token reservation estimate/,
      );
      await assert.rejects(
        () => reserveResourceOperation({
          owner: "owner-a",
          taskId: "task-1",
          provider: "grok",
          model: "test",
          free: true,
          inputTokens: 100,
          outputTokens: bad,
          db: unusedDb,
        }),
        /Invalid token reservation estimate/,
      );
    }
  });

  it("rejects negative or non-integer policy revisions before opening a transaction", async () => {
    const unusedDb = {
      transaction: async () => { throw new Error("must not transact"); },
    } as unknown as Sql;
    await assert.rejects(() => saveResourcePolicy("owner-a", {}, -1, unusedDb), /Invalid policy revision/);
    await assert.rejects(() => saveResourcePolicy("owner-a", {}, 1.2, unusedDb), /Invalid policy revision/);
  });

  it("requires atomic transaction support for reservation and settlement", async () => {
    const noTx = { query: async () => [] } as unknown as Sql;
    await assert.rejects(
      () => reserveResourceOperation({
        owner: "owner-a",
        taskId: "task-1",
        provider: "grok",
        model: "test",
        free: true,
        inputTokens: 10,
        outputTokens: 10,
        db: noTx,
      }),
      /Atomic resource authorization is unavailable/,
    );
    await assert.rejects(
      () => settleResourceOperation(
        { operationId: "op-1", taskId: "task-1", owner: "owner-a", day: "2026-12-16", estimate: 0, inputTokens: 10, outputTokens: 10 },
        { outcome: "succeeded" },
        noTx,
      ),
      /Atomic resource settlement is unavailable/,
    );
  });

  it("commits reservation and settles actual known token delta atomically", async () => {
    const queries: Array<{ text: string; params: unknown[] }> = [];
    const tx: Sql = {
      query: async (text: string, params: unknown[] = []) => {
        queries.push({ text, params });
        if (text.includes("select policy from mind_resource_policy")) {
          return [{
            policy: {
              freeOnly: true,
              allowUnknownCost: false,
              maxCallsPerDay: 10,
              maxConcurrent: 4,
              maxTokensPerDay: 10_000,
              maxDailyUsdMicros: null,
              maxCallUsdMicros: null,
              prices: {},
            },
          }];
        }
        if (text.includes("select * from mind_resource_day")) return [{ calls: 0, tokens: 0, reserved_usd_micros: 0, calculated_usd_micros: 0 }];
        if (text.includes("count(*)")) return [{ count: 0 }];
        if (text.includes("returning operation_id")) return [{ operation_id: params[1] }];
        return [];
      },
    } as unknown as Sql;
    const db = {
      transaction: async <T>(fn: (client: Sql) => Promise<T>) => fn(tx),
    } as unknown as Sql;

    const reservation = await reserveResourceOperation({
      owner: "owner-a",
      taskId: "task-9",
      provider: "grok",
      model: "free-model",
      free: true,
      inputTokens: 100,
      outputTokens: 50,
      db,
    });
    assert.equal(reservation.estimate, 0);
    await settleResourceOperation(reservation, { outcome: "succeeded", usage: { prompt_tokens: 80, completion_tokens: 20 } }, db);
    const deltaUpdate = queries.find((q) => q.text.includes("tokens=greatest(0,tokens-$3)+$4"));
    assert.ok(deltaUpdate, "must reconcile estimated tokens with actual prompt+completion tokens");
    assert.deepEqual(deltaUpdate.params.slice(2), [150, 100]);
  });
});
