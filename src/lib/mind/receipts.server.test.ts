import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { recordReceipt } from "./receipts.server.ts";

describe("receipts.server validation", () => {
  it("refuses blank owner ids and blank actions before hitting storage", async () => {
    await assert.rejects(
      () => recordReceipt("   ", { state: "PROPOSED", action: "write file", detail: "" }),
      /authenticated owner is required/i,
    );
    await assert.rejects(
      () => recordReceipt("owner-a", { state: "EXECUTED", action: "   \n  ", detail: "detail" }),
      /non-empty action/i,
    );
  });
});
