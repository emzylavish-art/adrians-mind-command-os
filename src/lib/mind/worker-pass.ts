import type { Sql } from "../db.ts";
import { haltFleet, maxModelCallsForRun, modelCallsUsedForRun, runDueSchedules, scheduleOwnerId, tickFleet, type AgentRun, type ScheduleAdmissionOutcome, type ScheduleJob } from "./fleet.ts";
import { clockZone } from "./schedule-clock.ts";
import { readHaltState } from "./halt.server.ts";
import { scheduleOccurrences } from "./schedule-policy.ts";
import { readSnapshot, snapshotRevision, updateOwnerWorkspace } from "./store.ts";
import { runFleetModelStepForUser } from "./fleet-model.server.ts";
import type { AuditEntry } from "./types.ts";
import { normalizeWorkspace } from "./workspace.ts";

export type WorkerPass = {
  owners: number; ran: number; skipped: number; failed: number; recovered: number;
  /** Local/hosted admission events in this pass, separate from terminal root transitions.
   * Queue/reconciliation counts are per occurrence; other counts are decisions per schedule.
   * A partial batch can queue an occurrence and defer the remainder in one pass.
   */
  admission?: Record<ScheduleAdmissionOutcome, number>;
};

export type Claim = { jobs: ScheduleJob[]; claimed: string[]; skipped: string[]; recovered: string[] };

function leaseKey(ownerId: string, id: string) {
  return `${ownerId}:${id}`;
}

function later(now: string, minutes: number) {
  const start = Date.parse(now);
  return new Date((Number.isFinite(start) ? start : Date.now()) + minutes * 60_000).toISOString();
}

function advance(job: ScheduleJob, now: string) {
  return scheduleOccurrences(job, now).nextRunAt;
}

export function claimSchedules(jobs: ScheduleJob[], now: string, workerId: string): Claim {
  const claimed: string[] = [];
  const skipped: string[] = [];
  const recovered: string[] = [];
  const nowMs = Date.parse(now);
  const next = jobs.map((job) => {
    if (!job.enabled) return job;
    if (!Number.isFinite(nowMs)) {
      skipped.push(job.id);
      return job;
    }
    const due = Date.parse(job.nextRunAt);
    if (!Number.isFinite(due)) {
      skipped.push(job.id);
      return { ...job, enabled: false, lastAdmissionError: "The schedule has an invalid due time. Nothing was dispatched.", lastError: "The schedule has an invalid due time. Nothing was dispatched." };
    }
    if (due > nowMs) return job;
    if (job.clockHour != null && !clockZone(job.timeZone).ok) {
      skipped.push(job.id);
      return { ...job, enabled: false, lastAdmissionError: "Enter a valid time zone.", lastError: "Enter a valid time zone." };
    }
    if (job.leaseWorker && (!job.leaseUntil || !Number.isFinite(Date.parse(job.leaseUntil)) || Date.parse(job.leaseUntil) > nowMs)) {
      skipped.push(job.id);
      return job;
    }
    if (job.leaseWorker && job.leaseUntil && Date.parse(job.leaseUntil) <= nowMs) recovered.push(job.id);
    // Preflight invalid clock fields before any executor is called.
    if (job.clockHour != null && (!Number.isInteger(job.clockHour) || job.clockHour < 0 || job.clockHour > 23 ||
      !Number.isInteger(job.clockMinute ?? 0) || (job.clockMinute ?? 0) < 0 || (job.clockMinute ?? 0) > 59)) {
      skipped.push(job.id);
      return { ...job, enabled: false, lastAdmissionError: "Enter a valid clock hour and minute.", lastError: "Enter a valid clock hour and minute." };
    }
    claimed.push(job.id);
    return { ...job, leaseWorker: workerId, leaseUntil: later(now, 1) };
  });
  return { jobs: next, claimed, skipped, recovered };
}

export async function runWorkerPass(
  sql: Sql,
  now: string,
  workerId: string,
  run: (job: ScheduleJob) => { ok: boolean; detail: string } = () => ({ ok: false, detail: "No schedule executor is configured. This job was not run." }),
): Promise<WorkerPass> {
  const rows = await sql<{ user_id: string }>`select user_id from mind_snapshot`;
  const summary: WorkerPass = { owners: rows.length, ran: 0, skipped: 0, failed: 0, recovered: 0 };
  for (const row of rows) {
    const claim = await updateOwnerWorkspace(sql, row.user_id, (current) => {
      const result = claimSchedules(current.halted ? [] : current.schedules, now, workerId);
      const changed = result.jobs.some((job, index) => job !== current.schedules[index]);
      return { result, workspace: result.claimed.length || changed ? { ...current, schedules: result.jobs } : undefined };
    });
    summary.skipped += claim.skipped.length;
    summary.recovered += claim.recovered.length;
    if (claim.claimed.length === 0) continue;
    const outcomes = new Map<string, { ok: boolean; detail: string }>();
    for (const id of claim.claimed) {
      const job = claim.jobs.find((item) => item.id === id);
      if (!job) continue;
      try { outcomes.set(id, run(job)); }
      catch { outcomes.set(id, { ok: false, detail: "The executor threw after dispatch. Its outcome is unknown; reconcile before another attempt." }); }
    }
    const audit: AuditEntry[] = [...outcomes.entries()].map(([id, outcome]) => ({
      id: `audit-${leaseKey(row.user_id, id)}-${now}`,
      at: now,
      action: outcome.ok ? "schedule_ran" : "schedule_failed",
      target: id,
      result: outcome.detail,
    }));
    const leases = new Map(claim.jobs.map((job) => [job.id, job.leaseUntil]));
    await updateOwnerWorkspace(sql, row.user_id, (current) => {
      const completed = new Set<string>();
      const schedules = current.schedules.map((job) => {
        const outcome = outcomes.get(job.id);
        if (!outcome || job.leaseWorker !== workerId || job.leaseUntil !== leases.get(job.id)) return job;
        completed.add(job.id);
        const failed = !outcome.ok;
        return { ...job, nextRunAt: advance(job, now), lastAttemptAt: now, lastRunAt: failed ? job.lastRunAt : now, lastAdmissionError: "", lastExecutionError: failed ? outcome.detail : "", lastError: failed ? outcome.detail : "", lastStatus: failed ? "failed" as const : "ran" as const, leaseWorker: null, leaseUntil: null };
      });
      const entries = audit.filter((entry) => completed.has(entry.target));
      return { result: undefined, workspace: entries.length ? { ...current, schedules, audit: [...entries, ...current.audit].slice(0, 200) } : undefined };
    });
    for (const outcome of outcomes.values()) summary[outcome.ok ? "ran" : "failed"] += 1;
  }
  return summary;
}

/** Advance only scheduled local runs. External tools remain waiting for the owner/runtime. */
export async function runLocalSchedulePass(sql: Sql, now: string, workerId: string, readStop = readHaltState, environment: "local-worker" | "hosted-worker" = "local-worker"): Promise<WorkerPass> {
  if (!sql.transaction) throw new Error("A schedule pass requires transactional storage.");
  const owners = await sql<{ user_id: string }>`select user_id from mind_snapshot`;
  const emptyAdmission = (): Record<ScheduleAdmissionOutcome, number> => ({ queued: 0, reconciled: 0, rejected: 0, deferred: 0, review: 0, skipped: 0 });
  const admission = emptyAdmission();
  const summary: WorkerPass = { owners: owners.length, ran: 0, failed: 0, skipped: 0, recovered: 0, admission };
  for (const owner of owners) {
    const stop = await readStop(owner.user_id);
    if (stop === "unknown") {
      summary.skipped++;
      continue;
    }
    const result = await updateOwnerWorkspace(sql, owner.user_id, async (current, _raw, tx) => {
      let sharedStop = false;
      if (environment === "hosted-worker") {
        // The row used by setDurableHalt serializes a committed stop with the
        // scheduled work's snapshot transaction, including first use.
        await tx.query("insert into mind_control(user_id,halted) values($1,false) on conflict do nothing", [owner.user_id]);
        const [control] = await tx.query<{ halted: boolean }>("select halted from mind_control where user_id=$1 for update", [owner.user_id]);
        if (typeof control?.halted !== "boolean") throw new Error("The schedule could not confirm the account stop.");
        sharedStop = control.halted;
      }
      if (current.halted || stop === "on" || sharedStop) {
        const pending = current.schedules.some((job) => job.enabled) || current.runs.some((run) => !["completed", "failed", "canceled"].includes(run.state));
        if (!pending) return { result: { ran: 0, failed: 0, admission: emptyAdmission() } };
        const stopped = haltFleet({ ...current, halted: true }, now);
        return { workspace: { ...stopped, schedules: stopped.schedules.map((job) => ({ ...job, enabled: false })) }, result: { ran: 0, failed: 0, admission: emptyAdmission() } };
      }
      const heartbeat = { ...current, schedules: current.schedules.map(job => job.enabled && job.executionTarget === environment ? { ...job, workerId, workerHeartbeatAt: now } : job) };
      const passAdmission = emptyAdmission();
      const due = runDueSchedules(heartbeat, now, environment, outcome => { passAdmission[outcome]++; });
      // Use the same explicit/legacy ownership resolver as admission and tickFleet.
      // Keep other targets and unresolved identities outside this worker's lease set.
      const owned = (run: AgentRun) => {
        const ownerId = scheduleOwnerId(run, due.schedules, due.runs);
        return ownerId !== undefined && due.schedules.some(job => job.id === ownerId && (job.executionTarget ?? "browser") === environment);
      };
      const scheduledRuns = due.runs.filter(owned);
      const active = scheduledRuns.some((run) => run.state === "queued" || run.state === "running");
      const justAttempted = due.schedules.some((job, i) => job !== heartbeat.schedules[i]);
      const heartbeatChanged = heartbeat.schedules.some((job, i) => job !== current.schedules[i]);
      if (!active && !justAttempted && !heartbeatChanged) return { result: { ran: 0, failed: 0, admission: passAdmission } };
      const stepped = tickFleet({ ...due, runs: scheduledRuns }, { workerId, now, runtime: "scheduled-local", environment, capacityRuns: due.runs });
      const changed = stepped.runs.filter((run) => !run.parentId && current.runs.find(old => old.id === run.id)?.state !== run.state);
      // This local step finished inside the owner snapshot transaction. A later one-shot
      // process can safely take the next step as soon as the transaction commits.
      const released = stepped.runs.map((run) => run.workerId === workerId ? { ...run, workerId: null, leaseUntil: null } : run);
      return {
        workspace: { ...stepped, runs: [...released, ...due.runs.filter((run) => !owned(run))] },
        result: { ran: changed.filter((r) => r.state === "completed").length, failed: passAdmission.rejected + changed.filter((r) => r.state === "failed").length, admission: passAdmission },
      };
    });
    summary.ran += result.ran;
    summary.failed += result.failed;
    for (const outcome of Object.keys(admission) as ScheduleAdmissionOutcome[]) admission[outcome] += result.admission[outcome];
  }
  return summary;
}


export type PersistentWorkerPass = WorkerPass & { modelsDispatched: number; checkInsDue: number; expired: number };

/**
 * Hosted persistent-run pass. Only explicitly opted-in runs are considered.
 * Local workspace tools may advance; model steps require an exact owner grant
 * and are restricted to verified free pricing. Browser/mail actions are never
 * dispatched by this worker.
 */
export async function runPersistentAgentPass(sql: Sql, now: string, workerId: string, readStop = readHaltState): Promise<PersistentWorkerPass> {
  if (!sql.transaction) throw new Error("Persistent execution requires transactional shared storage.");
  const owners = await sql<{ user_id: string }>`select user_id from mind_snapshot`;
  const summary: PersistentWorkerPass = { owners: owners.length, ran: 0, failed: 0, skipped: 0, recovered: 0, modelsDispatched: 0, checkInsDue: 0, expired: 0 };
  for (const owner of owners) {
    const stop = await readStop(owner.user_id);
    if (stop === "unknown") { summary.skipped++; continue; }
    const pass = await updateOwnerWorkspace(sql, owner.user_id, async (current, _raw, tx) => {
      await tx.query("insert into mind_control(user_id,halted) values($1,false) on conflict do nothing", [owner.user_id]);
      const [control] = await tx.query<{ halted: boolean }>("select halted from mind_control where user_id=$1 for update", [owner.user_id]);
      if (typeof control?.halted !== "boolean") throw new Error("The persistent worker could not confirm the account stop.");
      if (current.halted || stop === "on" || control.halted) {
        const stopped = haltFleet({ ...current, halted: true }, now);
        return { workspace: stopped, result: { changed: true, skipped: 1, checkInsDue: 0, expired: 0, ran: 0, failed: 0 } };
      }
      const terminal = new Set(["completed", "failed", "canceled"]);
      let checkInsDue = 0, expired = 0;
      const eligible = current.runs.map(run => {
        const policy = run.persistent;
        if (!policy?.enabled || run.executionTarget !== "hosted-worker" || terminal.has(run.state)) return run;
        const deadline = Date.parse(policy.deadlineAt);
        const checkIn = Date.parse(policy.nextCheckInAt);
        if (!Number.isFinite(deadline) || deadline <= Date.parse(now)) {
          expired++;
          return { ...run, state: "paused" as const, workerId: null, leaseUntil: null,
            persistent: { ...policy, pauseReason: "duration_limit" as const, lastCheckpointAt: now },
            error: "Persistent duration limit reached. Resume only after reviewing the remaining work.", updatedAt: now };
        }
        if (!Number.isFinite(checkIn) || checkIn <= Date.parse(now)) {
          checkInsDue++;
          return { ...run, state: "paused" as const, workerId: null, leaseUntil: null,
            persistent: { ...policy, pauseReason: "owner_check_in" as const, lastCheckpointAt: now },
            error: "Owner check-in is due. Review progress before resuming.", updatedAt: now };
        }
        const modelCount = modelCallsUsedForRun(run);
        const modelLimit = maxModelCallsForRun(run, current.agents.find(agent => agent.id === run.agentId)?.maxModelCalls);
        const operationReservesBudget = run.modelOperation?.state === "claimed" || run.modelOperation?.state === "uncertain" || run.modelOperation?.state === "reconciled_dispatched";
        const unresolvedModelClaim = run.modelOperation?.state === "claimed" || run.modelOperation?.state === "uncertain";
        const checkpointedOperation = operationReservesBudget
          ? { ...run.modelOperation!, budgetCounted: true }
          : run.modelOperation;
        if (run.plan[run.step]?.tool === "model" && modelCount >= modelLimit && !unresolvedModelClaim) {
          return { ...run, state: "paused" as const, workerId: null, leaseUntil: null,
            persistent: { ...policy, modelCallsUsed: modelCount, pauseReason: "model_call_limit" as const, lastCheckpointAt: now },
            error: "Persistent or per-agent model-call limit reached. Review the unfinished task before authorizing more calls.", updatedAt: now };
        }
        return { ...run, modelOperation: checkpointedOperation, persistent: { ...policy, modelCallsUsed: modelCount } };
      });
      const active = eligible.filter(run => run.persistent?.enabled && run.executionTarget === "hosted-worker" && !terminal.has(run.state) && run.state !== "paused");
      const beforeById = new Map(active.map(run => [run.id, run]));
      const stepped = tickFleet({ ...current, runs: active }, { workerId, now, runtime: "scheduled-local", environment: "hosted-worker", capacityRuns: eligible });
      const byId = new Map(stepped.runs.map(run => [run.id, run]));
      const ran = stepped.runs.filter(run => {
        const before = beforeById.get(run.id);
        return !!before && (run.step > before.step || run.state === "completed" && before.state !== "completed");
      }).length;
      const failed = stepped.runs.filter(run => run.state === "failed" && beforeById.get(run.id)?.state !== "failed").length;
      const runs = eligible.map(run => {
        const changed = byId.get(run.id);
        if (!changed) return run;
        return { ...changed, workerId: null, leaseUntil: null,
          persistent: changed.persistent ? { ...changed.persistent, lastCheckpointAt: now } : undefined };
      });
      const changed = runs.some(run => JSON.stringify(run) !== JSON.stringify(current.runs.find(old => old.id === run.id)));
      const mergedRuns = current.runs.map(run => runs.find(item => item.id === run.id) ?? run);
      return { workspace: changed ? { ...current, runs: mergedRuns } : undefined,
        result: { changed, skipped: 0, checkInsDue, expired, ran, failed } };
    });
    if (!pass.changed) summary.skipped += pass.skipped;
    summary.checkInsDue += pass.checkInsDue;
    summary.expired += pass.expired;
    summary.ran += pass.ran ?? 0;
    summary.failed += pass.failed ?? 0;

    // Model execution is a separate, bounded provider operation. It is allowed
    // only after the owner granted the exact pending model step; free-only is
    // enforced again by the financial/provider dispatch layer.
    for (let attempt = 0; attempt < 4; attempt++) {
      const raw = await readSnapshot(sql, owner.user_id);
      if (!raw) break;
      const ws = normalizeWorkspace(raw);
      const run = ws.runs.find(item => item.persistent?.enabled && item.executionTarget === "hosted-worker"
        && ["queued", "waiting_external"].includes(item.state)
        && item.plan[item.step]?.tool === "model"
        && item.pendingApproval?.tool === "model" && item.pendingApproval.state === "granted");
      if (!run) break;
      const result = await runFleetModelStepForUser(owner.user_id, {
        runId: run.id, expectedRevision: snapshotRevision(raw), freeOnly: true, allowPaid: false,
      });
      if (!result.ok) { summary.failed++; break; }
      if (!result.dispatched) { summary.failed++; break; }
      summary.modelsDispatched++;
      summary.ran++;
      await updateOwnerWorkspace(sql, owner.user_id, current => ({
        workspace: { ...current, runs: current.runs.map(item => item.id === run.id && item.persistent
          ? { ...item,
              ...(item.modelOperation && ["claimed", "uncertain", "reconciled_dispatched"].includes(item.modelOperation.state)
                ? { modelOperation: { ...item.modelOperation, budgetCounted: true } }
                : {}),
              persistent: { ...item.persistent,
                modelCallsUsed: modelCallsUsedForRun(item),
                lastCheckpointAt: now } }
          : item) },
        result: undefined,
      }));
    }
  }
  return summary;
}
