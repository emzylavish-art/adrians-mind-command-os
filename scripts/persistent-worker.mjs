#!/usr/bin/env node
/**
 * Hosted persistent-agent worker.
 *
 * Required: shared Neon/Postgres connection configured through the app's DB
 * environment. This is a separate long-lived process; it is not deployed by
 * this script and must not be run against a local PGlite database.
 *
 * MIND_PERSISTENT_WORKER_ID       stable unique worker id (optional)
 * MIND_PERSISTENT_WORKER_INTERVAL_MS  poll interval; 5s-60s, default 15s
 *
 * The worker advances only explicitly opted-in runs. It can execute local
 * workspace steps and exact owner-approved FREE model steps. It never
 * dispatches browser or Gmail operations and never enables paid model calls.
 */
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { dbSource, getSql } from "../src/lib/mind/db.ts";
import { runPersistentAgentPass } from "../src/lib/mind/worker-pass.ts";
import { writeWorkerHeartbeat } from "../src/lib/mind/worker-heartbeat.server.ts";

if (dbSource !== "neon") {
  throw new Error("The persistent worker requires shared Neon/Postgres storage. Local PGlite is not supported.");
}

const sql = await getSql();
if (!sql.transaction) throw new Error("The persistent worker requires transactional database support.");
const workerId = (process.env.MIND_PERSISTENT_WORKER_ID || `persistent-${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`).slice(0, 120);
const intervalMs = Math.max(5_000, Math.min(60_000, Number(process.env.MIND_PERSISTENT_WORKER_INTERVAL_MS) || 15_000));
const startedAt = new Date().toISOString();
let stopping = false;
let passCount = 0;
let lastPassAt = null;
let lastError = "";

function log(event, detail) {
  process.stdout.write(JSON.stringify({ at: new Date().toISOString(), workerId, event, detail }) + "\n");
}
function stop() { stopping = true; }
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

await writeWorkerHeartbeat(sql, { workerId, startedAt, heartbeatAt: new Date().toISOString(), running: true });
log("start", `Polling shared Postgres every ${intervalMs}ms. Paid models and external browser/mail actions are disabled.`);

while (!stopping) {
  const now = new Date().toISOString();
  try {
    const result = await runPersistentAgentPass(sql, now, workerId);
    passCount += 1;
    lastPassAt = now;
    lastError = "";
    await writeWorkerHeartbeat(sql, {
      workerId, startedAt, heartbeatAt: new Date().toISOString(), running: true,
      lastPassAt, owners: result.owners, ran: result.ran, skipped: result.skipped,
      failed: result.failed, recovered: result.recovered, passCount, lastError,
    });
    log("pass", `owners=${result.owners} advanced=${result.ran} modelSteps=${result.modelsDispatched} checkInsDue=${result.checkInsDue} expired=${result.expired} failed=${result.failed}`);
  } catch (error) {
    lastError = (error instanceof Error ? error.message : String(error)).slice(0, 240);
    await writeWorkerHeartbeat(sql, {
      workerId, startedAt, heartbeatAt: new Date().toISOString(), running: true,
      lastPassAt, passCount, lastError,
    }).catch(() => {});
    log("pass-error", lastError);
  }
  if (stopping) break;
  await new Promise(resolve => setTimeout(resolve, intervalMs));
}

await writeWorkerHeartbeat(sql, {
  workerId, startedAt, heartbeatAt: new Date().toISOString(), running: false,
  lastPassAt, passCount, lastError,
});
log("shutdown", "Worker stopped after the current pass.");
