import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { reserveOwnerDispatch, saveDispatchPolicy } from "./dispatch-controls.server.ts";

describe("dispatch-controls.server limits and fail-closed guarantees", () => {
  it("refuses blank owner ids on policy save and dispatch reservation", async () => {
    const db = Object.assign(async () => [], { query: async () => [] }) as unknown as Sql;
    const save = await saveDispatchPolicy("   ", { paused: false, dailyLimit: 100, expectedRevision: 0 }, db);
    assert.equal(save.ok, false);
    const reserve = await reserveOwnerDispatch("   ", db);
    assert.equal(reserve.ok, false);
    assert.equal(reserve.status, 401);
  });

  it("blocks dispatch with 403 when paused and 429 when daily or per-minute limits are exhausted", async () => {
    const now = Date.UTC(2026, 11, 16, 0, 0, 0);
    const makeTxDb = (paused: boolean, dayUsed: number, minUsed: number) => {
      const tx = Object.assign(
        async (strings: TemplateStringsArray) => {
          const text = strings.join("?");
          if (text.includes("select paused,daily_limit")) return [{ paused, daily_limit: 5 }];
          if (text.includes("select bucket,used")) {
            return [
              { bucket: "day:2026-12-16", used: dayUsed },
              { bucket: `minute:${Math.floor(now / 60000)}`, used: minUsed },
            ];
          }
          if (text.includes("select policy,revision")) return [{ policy: { enabled: false, freeOnly: false, dailyLimitMicros: 0, weeklyLimitMicros: 0, monthlyLimitMicros: 0, taskLimitMicros: 0, approvalAboveMicros: 0, providerMonthlyCaps: {}, projectMonthlyCaps: {}, ceilings: [] }, revision: 1 }];
          return [];
        },
        { query: async () => [] },
      );
      return { transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as Sql;
    };
    const paused = await reserveOwnerDispatch("owner-1", makeTxDb(true, 0, 0), now);
    assert.equal(paused.ok, false);
    assert.equal(paused.status, 403);

    const daily = await reserveOwnerDispatch("owner-1", makeTxDb(false, 5, 0), now);
    assert.equal(daily.ok, false);
    assert.equal(daily.status, 429);

    const perMin = await reserveOwnerDispatch("owner-1", makeTxDb(false, 1, 24), now);
    assert.equal(perMin.ok, false);
    assert.equal(perMin.status, 429);
  });

  it("fails closed with 503 when atomic transactions are unavailable", async () => {
    const db = Object.assign(async () => [], { query: async () => [] }) as unknown as Sql;
    const res = await reserveOwnerDispatch("owner-1", db);
    assert.equal(res.ok, false);
    assert.equal(res.status, 503);
  });
});
