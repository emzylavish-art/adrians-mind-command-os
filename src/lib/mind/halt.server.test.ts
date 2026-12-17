import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { haltIsOn, readHaltSnapshot, readHaltState, readSharedHalt, setDurableHalt, updateSharedHalt } from "./halt.server.ts";
import { setHaltDirectory } from "./halt-file.ts";
import type { Sql } from "../db.ts";

function withTempDataDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const prevDb = process.env.DATABASE_URL;
  const prevVercel = process.env.VERCEL;
  const prevGrok = process.env.GROK_PROJECT_ID;
  const dir = mkdtempSync(join(tmpdir(), "mind-halt-test-"));
  setHaltDirectory(dir);
  delete process.env.DATABASE_URL;
  delete process.env.VERCEL;
  delete process.env.GROK_PROJECT_ID;
  return fn(dir).finally(() => {
    if (prevDb === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevDb;
    if (prevVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = prevVercel;
    if (prevGrok === undefined) delete process.env.GROK_PROJECT_ID; else process.env.GROK_PROJECT_ID = prevGrok;
    rmSync(dir, { recursive: true, force: true });
  });
}

describe("halt.server fail-closed emergency stop invariants", () => {
  it("fails closed on empty owner ids across read and shared helpers", async () => {
    assert.equal(await readHaltState(""), "unknown");
    assert.equal(await haltIsOn(""), true);
    assert.deepEqual(await readHaltSnapshot(""), { state: "unknown", revision: null });
    assert.deepEqual(await setDurableHalt("", false), { ok: false, error: "Sign in is required." });

    const unusedSql = {
      query: async () => { throw new Error("must not query with empty owner id"); },
      transaction: async () => { throw new Error("must not transact with empty owner id"); },
    } as unknown as Sql;
    assert.deepEqual(await readSharedHalt(unusedSql, "   "), { state: "unknown", revision: null });
    await assert.rejects(() => updateSharedHalt(unusedSql, "", false), /Sign in is required/);
  });

  it("isolates stop state per owner and enforces optimistic revision on resume", async () => {
    await withTempDataDir(async () => {
      const stopA = await setDurableHalt("owner-alpha", true);
      assert.equal(stopA.ok, true);
      assert.equal(await haltIsOn("owner-alpha"), true);
      assert.equal(await haltIsOn("owner-beta"), false);

      const snapshotA = await readHaltSnapshot("owner-alpha");
      assert.equal(snapshotA.state, "on");
      assert.ok(snapshotA.revision);

      const staleResume = await setDurableHalt("owner-alpha", false, "stale-revision");
      assert.equal(staleResume.ok, false);
      assert.match(staleResume.error, /changed elsewhere/i);
      assert.equal(await haltIsOn("owner-alpha"), true);

      const resumed = await setDurableHalt("owner-alpha", false, snapshotA.revision!);
      assert.equal(resumed.ok, true);
      assert.equal(await haltIsOn("owner-alpha"), false);
    });
  });

  it("treats corrupt local halt state as halted (unknown -> haltIsOn true)", async () => {
    await withTempDataDir(async (dir) => {
      const path = join(dir, `${createHash("sha256").update("owner-corrupt").digest("hex")}.json`);
      writeFileSync(path, "{not valid json", "utf8");
      assert.equal(await readHaltState("owner-corrupt"), "unknown");
      assert.equal(await haltIsOn("owner-corrupt"), true);
    });
  });

  it("rejects non-boolean halt values without altering state", async () => {
    await withTempDataDir(async () => {
      await setDurableHalt("owner-bool", true);
      const invalid = await setDurableHalt("owner-bool", "off" as unknown as boolean);
      assert.equal(invalid.ok, false);
      assert.match(invalid.error, /explicit boolean/i);
      assert.equal(await haltIsOn("owner-bool"), true);
    });
  });
});
