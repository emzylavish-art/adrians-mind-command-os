import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { consumeSharedMindRateLimit, consumeSqlRateLimit } from "./rate-limit.server.ts";

describe("rate-limit.server fail-closed invariants", () => {
  it("rejects blank ownerId/bucket and non-positive or non-integer window inputs without hitting storage", async () => {
    let called = false;
    const db = { query: async () => { called = true; return []; } } as unknown as Sql;
    assert.deepEqual(await consumeSqlRateLimit(db, "chat", "  ", 5, 60_000, 1000), { ok: false, retryAfterSec: 60 });
    assert.deepEqual(await consumeSqlRateLimit(db, "  ", "owner-1", 5, 60_000, 1000), { ok: false, retryAfterSec: 60 });
    assert.deepEqual(await consumeSqlRateLimit(db, "chat", "owner-1", 0, 60_000, 1000), { ok: false, retryAfterSec: 60 });
    assert.deepEqual(await consumeSqlRateLimit(db, "chat", "owner-1", 5, 0, 1000), { ok: false, retryAfterSec: 60 });
    assert.equal(called, false);
  });

  it("computes retryAfterSec honestly when atomic SQL count exceeds the limit", async () => {
    const db = {
      query: async () => [{ request_count: 6, window_started_ms: 100_000 }],
    } as unknown as Sql;
    assert.deepEqual(await consumeSqlRateLimit(db, "chat", "owner-1", 5, 60_000, 125_500), {
      ok: false,
      retryAfterSec: 35,
    });
  });

  it("fails closed when VERCEL_ENV is set without DATABASE_URL", async () => {
    const prevDb = process.env.DATABASE_URL;
    const prevVercel = process.env.VERCEL;
    const prevEnv = process.env.VERCEL_ENV;
    delete process.env.DATABASE_URL;
    delete process.env.VERCEL;
    process.env.VERCEL_ENV = "production";
    try {
      const result = await consumeSharedMindRateLimit("chat", "owner-1", 10, 60_000, 1000);
      assert.equal(result.ok, false);
      assert.equal("unavailable" in result && result.unavailable, true);
    } finally {
      if (prevDb === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevDb;
      if (prevVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = prevVercel;
      if (prevEnv === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = prevEnv;
    }
  });
});
