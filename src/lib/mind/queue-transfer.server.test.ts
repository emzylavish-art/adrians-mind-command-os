import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { runQueueTransfer } from "./queue-transfer.server.ts";

describe("queue-transfer.server guards", () => {
  it("refuses blank owners, invalid scopes, and unavailable transactions", async () => {
    const db = { query: async () => [] } as unknown as Sql;
    assert.equal((await runQueueTransfer(db, "   ", { scope: { kind: "general" } })).status, 401);
    assert.equal((await runQueueTransfer(db, "owner-1", { scope: { kind: "bogus" } })).status, 400);
    assert.equal((await runQueueTransfer(db, "owner-1", { scope: { kind: "home" }, action: "list" })).status, 503);
  });

  it("blocks unsupported actions and invalid draft ids inside a transaction", async () => {
    const tx = { query: async () => [] };
    const db = { transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as Sql;
    const badCancel = await runQueueTransfer(db, "owner-1", { scope: { kind: "home" }, action: "cancel", id: "../bad" });
    assert.equal(badCancel.status, 400);
    const badAction = await runQueueTransfer(db, "owner-1", { scope: { kind: "home" }, action: "drop", id: "11111111-1111-4111-8111-111111111111", claimId: "22222222-2222-4222-8222-222222222222" });
    assert.equal(badAction.status, 400);
  });
});
