import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { notificationKey } from "./notification-marks.ts";
import { saveNotificationMarks } from "./notification-marks.server.ts";

describe("notification-marks.server validation and atomicity", () => {
  it("rejects malformed mark keys and invalid visibility values", async () => {
    const db = { query: async () => [] } as unknown as Sql;
    const res = await saveNotificationMarks(db, "owner-1", [{ key: "not-sha256", visibility: 1 }]);
    assert.equal(res.status, 400);
  });

  it("returns 503 when atomic transactions are unavailable", async () => {
    const key = await notificationKey("notice-1");
    const db = { query: async () => [] } as unknown as Sql;
    const res = await saveNotificationMarks(db, "owner-1", [{ key, visibility: 1 }]);
    assert.equal(res.status, 503);
  });

  it("deduplicates marks keeping highest visibility inside a single owner-locked transaction", async () => {
    const key = await notificationKey("notice-2");
    const calls: { sql: string; params: unknown[] }[] = [];
    const tx = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return [];
      },
    };
    const db = {
      query: async () => [],
      transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    } as unknown as Sql;

    const res = await saveNotificationMarks(db, "owner-1", [
      { key, visibility: 1 },
      { key, visibility: 2 },
    ]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { saved: true });
    assert.equal(calls.length, 4);
    assert.match(calls[1]!.sql, /for update/);
    const inserted = JSON.parse(String(calls[2]!.params[1])) as { key: string; visibility: number }[];
    assert.deepEqual(inserted, [{ key, visibility: 2 }]);
  });
});
