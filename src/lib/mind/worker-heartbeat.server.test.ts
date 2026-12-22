import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Sql } from "../db.ts";
import { interpretWorkerHealth } from "./worker-health.ts";
import {
  readLatestWorkerHeartbeat,
  readWorkerStatusFile,
  writeWorkerHeartbeat,
} from "./worker-heartbeat.server.ts";

function fakeSql(rows: unknown[] = []) {
  const calls: Array<{ text: string; params: unknown[] }> = [];
  const sql = Object.assign(
    async () => rows,
    {
      query: async <T>(text: string, params: unknown[] = []) => {
        calls.push({ text, params });
        return rows as T[];
      },
    },
  ) as unknown as Sql;
  return { sql, calls };
}

test("writeWorkerHeartbeat upserts clamped counters and truncates lastError", async () => {
  const { sql, calls } = fakeSql();
  await writeWorkerHeartbeat(sql, {
    workerId: "w-1",
    startedAt: "2026-12-15T10:00:00.000Z",
    heartbeatAt: "2026-12-15T10:01:00.000Z",
    running: true,
    owners: -3,
    ran: 2.9,
    skipped: Number.NaN,
    failed: Number.POSITIVE_INFINITY,
    recovered: Number.NEGATIVE_INFINITY,
    passCount: 4.7,
    lastError: "x".repeat(300),
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /insert into mind_worker_heartbeat/i);
  assert.equal(calls[0].params[0], "w-1");
  assert.equal(calls[0].params[4], null);
  assert.equal(calls[0].params[5], 0);
  assert.equal(calls[0].params[6], 2);
  assert.equal(calls[0].params[7], 0);
  assert.equal(calls[0].params[8], 0);
  assert.equal(calls[0].params[9], 0);
  assert.equal(calls[0].params[10], 4);
  assert.equal((calls[0].params[11] as string).length, 240);
});

test("readLatestWorkerHeartbeat returns normalized shared-database heartbeat or null", async () => {
  const empty = fakeSql([]);
  assert.equal(await readLatestWorkerHeartbeat(empty.sql), null);

  const badDate = fakeSql([{
    running: true,
    heartbeat_at: "not-a-date",
    last_pass_at: null,
    owners: 1,
    ran: 0,
    skipped: 0,
    failed: 0,
    recovered: 0,
    pass_count: 1,
    last_error: "",
  }]);
  assert.equal(await readLatestWorkerHeartbeat(badDate.sql), null);

  const valid = fakeSql([{
    running: true,
    heartbeat_at: "2026-12-15T12:00:00.000Z",
    last_pass_at: "2026-12-15T11:59:30.000Z",
    owners: 2,
    ran: 3,
    skipped: 1,
    failed: 0,
    recovered: 0,
    pass_count: 10,
    last_error: "e".repeat(260),
  }]);
  const result = await readLatestWorkerHeartbeat(valid.sql);
  assert.deepEqual(result, {
    running: true,
    source: "shared_persistent_worker",
    heartbeatAt: "2026-12-15T12:00:00.000Z",
    lastPassAt: "2026-12-15T11:59:30.000Z",
    owners: 2,
    ran: 3,
    skipped: 1,
    failed: 0,
    recovered: 0,
    passCount: 10,
    lastError: "e".repeat(240),
  });
  const health = interpretWorkerHealth(result, Date.parse("2026-12-15T12:00:30.000Z"), 90_000);
  assert.equal(health.state, "shared");
  assert.equal(health.runtimeReady, true);
  assert.equal(health.configurationReadiness, "not_checked");
  assert.equal(health.serviceConnectivity, "not_checked");
});

test("readWorkerStatusFile reads local status file and returns null when missing or malformed", async () => {
  const prevCwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "mind-hb-"));
  try {
    process.chdir(dir);
    assert.equal(await readWorkerStatusFile(), null);

    mkdirSync(join(dir, ".data"), { recursive: true });
    writeFileSync(join(dir, ".data", "worker-status.json"), "{broken json");
    assert.equal(await readWorkerStatusFile(), null);

    writeFileSync(
      join(dir, ".data", "worker-status.json"),
      JSON.stringify({ running: true, heartbeatAt: "2026-12-15T12:05:00.000Z", source: "shared_persistent_worker", hosted: true, localOnly: false }),
    );
    const local = await readWorkerStatusFile();
    assert.equal(local?.running, true);
    assert.equal(local?.source, "local_schedule_worker");
    assert.equal(local?.hosted, true);
    assert.equal(local?.heartbeatAt, "2026-12-15T12:05:00.000Z");

    const now = Date.parse("2026-12-15T12:05:30.000Z");
    const localHealth = interpretWorkerHealth(local, now, 90_000);
    assert.equal(localHealth.state, "local");
    assert.equal(localHealth.runtimeReady, true);
    assert.equal(localHealth.configurationReadiness, "not_checked");
    assert.equal(localHealth.serviceConnectivity, "not_checked");
    assert.equal(interpretWorkerHealth(local, now + 120_000, 90_000).state, "offline");
    assert.equal(interpretWorkerHealth(local, now - 60_000, 90_000).state, "offline");
    assert.equal(interpretWorkerHealth(null, now, 90_000).state, "offline");
  } finally {
    process.chdir(prevCwd);
    rmSync(dir, { recursive: true, force: true });
  }
});
