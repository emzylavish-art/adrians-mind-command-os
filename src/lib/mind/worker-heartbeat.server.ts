import { readFileSync } from "node:fs";
import type { Sql } from "../db.ts";
import type { WorkerFile } from "./worker-health.ts";

type HeartbeatRow = {
  running: boolean;
  heartbeat_at: string | Date;
  last_pass_at: string | Date | null;
  owners: number;
  ran: number;
  skipped: number;
  failed: number;
  recovered: number;
  pass_count: number;
  last_error: string;
};

function iso(value: string | Date | null): string | null {
  if (value == null) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function clampCounter(value: number | undefined): number {
  const n = Math.floor(Number(value ?? 0));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export async function writeWorkerHeartbeat(sql: Sql, input: {
  workerId: string;
  startedAt: string;
  heartbeatAt: string;
  running: boolean;
  lastPassAt?: string | null;
  owners?: number;
  ran?: number;
  skipped?: number;
  failed?: number;
  recovered?: number;
  passCount?: number;
  lastError?: string;
}): Promise<void> {
  await sql.query(
    `insert into mind_worker_heartbeat
      (worker_id,started_at,heartbeat_at,running,last_pass_at,owners,ran,skipped,failed,recovered,pass_count,last_error,updated_at)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
     on conflict(worker_id) do update set
       heartbeat_at=excluded.heartbeat_at,
       running=excluded.running,
       last_pass_at=coalesce(excluded.last_pass_at,mind_worker_heartbeat.last_pass_at),
       owners=excluded.owners, ran=excluded.ran, skipped=excluded.skipped,
       failed=excluded.failed, recovered=excluded.recovered, pass_count=excluded.pass_count,
       last_error=excluded.last_error, updated_at=now()`,
    [
      input.workerId,
      input.startedAt,
      input.heartbeatAt,
      input.running,
      input.lastPassAt ?? null,
      // @deprecated 2026-12-15: Math.max(0, Math.floor(v ?? 0)) passed NaN through unchanged;
      // superseded by clampCounter(), which normalizes NaN/Infinity/negative inputs to 0.
      // Math.max(0, Math.floor(input.owners ?? 0)),
      // Math.max(0, Math.floor(input.ran ?? 0)),
      // Math.max(0, Math.floor(input.skipped ?? 0)),
      // Math.max(0, Math.floor(input.failed ?? 0)),
      // Math.max(0, Math.floor(input.recovered ?? 0)),
      // Math.max(0, Math.floor(input.passCount ?? 0)),
      clampCounter(input.owners),
      clampCounter(input.ran),
      clampCounter(input.skipped),
      clampCounter(input.failed),
      clampCounter(input.recovered),
      clampCounter(input.passCount),
      (input.lastError ?? "").slice(0, 240),
    ],
  );
}

export async function readLatestWorkerHeartbeat(sql: Sql): Promise<WorkerFile | null> {
  const rows = await sql.query<HeartbeatRow>(
    `select running,heartbeat_at::text as heartbeat_at,last_pass_at::text as last_pass_at,
       owners,ran,skipped,failed,recovered,pass_count,last_error
     from mind_worker_heartbeat order by heartbeat_at desc limit 1`,
  );
  const row = rows[0];
  if (!row) return null;
  const heartbeatAt = iso(row.heartbeat_at);
  if (!heartbeatAt) return null;
  return {
    running: row.running === true,
    source: "shared_persistent_worker",
    heartbeatAt,
    lastPassAt: iso(row.last_pass_at),
    owners: Number(row.owners) || 0,
    ran: Number(row.ran) || 0,
    skipped: Number(row.skipped) || 0,
    failed: Number(row.failed) || 0,
    recovered: Number(row.recovered) || 0,
    passCount: Number(row.pass_count) || 0,
    lastError: typeof row.last_error === "string" ? row.last_error.slice(0, 240) : "",
  };
}

/** Prefer the shared persistent-agent heartbeat; the local schedule-worker file remains the fallback. */
export async function readWorkerStatusFile(): Promise<WorkerFile | null> {
  try {
    const { dbSource, getSql } = await import("../db.ts");
    if (dbSource === "neon") {
      const heartbeat = await readLatestWorkerHeartbeat(await getSql());
      if (heartbeat) return heartbeat;
    }
  } catch {
    // A not-yet-applied heartbeat migration must not be mistaken for a live worker.
  }
  try {
    const local: unknown = JSON.parse(readFileSync(".data/worker-status.json", "utf8"));
    if (!local || typeof local !== "object" || Array.isArray(local)) return null;
    // Source is assigned by the server-side file path, never by JSON metadata such as hosted=true.
    return { ...(local as WorkerFile), source: "local_schedule_worker" };
  } catch {
    return null;
  }
}
