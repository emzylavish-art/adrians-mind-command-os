import type { Sql } from "../db.ts";
import { haltFleet, runDueSchedules, scheduleOwnerId, tickFleet, type AgentRun, type ScheduleAdmissionOutcome, type ScheduleJob } from "./fleet.ts";
import { clockZone } from "./schedule-clock.ts";
import { readHaltState } from "./halt.server.ts";
import { scheduleOccurrences } from "./schedule-policy.ts";
import { readSnapshot, snapshotRevision, updateOwnerWorkspace } from "./store.ts";
import { runFleetModelStepForUser } from "./fleet-model.server.ts";
import { assertOwnerMemoryDispatch } from "./memory/policy.server.ts";
import { emptyWorkspace, normalizeWorkspace } from "./workspace.ts";
import { refreshScheduleDiscovery, scheduleModelReviewWindowActive } from "./schedule-intelligence.ts";
import { modelAssistScheduleDiscovery, scheduleModelInputFingerprint, type ScheduleModelAssistResult } from "./schedule-intelligence-model.server.ts";
import { refreshSkillSourceWatches, skillSourceDue } from "./skill-upstream.server.ts";
import { runScheduledSkillForgeHarvest } from "./skill-forge.server.ts";
import type { SkillSourceWatch, ScheduleDiscoveryState, AuditEntry } from "./types.ts";

export type WorkerPass = {
  owners: number; ran: number; skipped: number; failed: number; recovered: number;
  /** Local/hosted admission events in this pass, separate from terminal root transitions.
   * Queue/reconciliation counts are per occurrence; other counts are decisions per schedule.
   * A partial batch can queue an occurrence and defer the remainder in one pass.
   */
  admission?: Record<ScheduleAdmissionOutcome, number>;
  skillSourcesChecked?: number;
  modelReviewsAttempted?: number;
  skillForgeHarvest?: { skipped: boolean; version?: number; sourceCount?: number; sourceFailures?: number };
};

export type Claim = { jobs: ScheduleJob[]; claimed: string[]; skipped: string[]; recovered: string[] };

/** Bound concurrent owner/database work so recovery or a large tenant set cannot stampede the pool. */
export const WORKER_OWNER_IO_CONCURRENCY = 4;

/** Model-assisted semantic reviews honor the owner's cadence; failed/unavailable
 * attempts keep a 15-minute minimum retry cooldown; actual retries wait for the next worker pass.
 * Deterministic indexing and due-schedule execution remain independent of this gate.
 */
export function scheduleModelReviewDue(state: ScheduleDiscoveryState, now: string): boolean {
  const nowMs = Date.parse(now);
  if (!scheduleModelReviewWindowActive(state.settings, now)) return false;
  const lastAttempt = state.modelReviewedAt ? Date.parse(state.modelReviewedAt) : Number.NaN;
  if (!Number.isFinite(lastAttempt)) return true;
  const elapsed = nowMs - lastAttempt;
  if (elapsed < 0) return false;
  const failed = state.modelStatus === "unavailable" || state.modelStatus === "error";
  const allowed = [60, 180, 360, 720, 1440];
  const intervalMinutes = allowed.includes(state.settings.reviewIntervalMinutes) ? state.settings.reviewIntervalMinutes : 60;
  const minimumIntervalMs = failed ? 15 * 60_000 : intervalMinutes * 60_000;
  return elapsed >= minimumIntervalMs;
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("Concurrency limit must be a positive integer.");
  const results = new Array<R>(items.length);
  let cursor = 0;
  let failed = false;
  const workers = Math.min(items.length, limit);
  const settled = await Promise.allSettled(Array.from({ length: workers }, async () => {
    while (!failed) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index]!, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }));
  const rejection = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (rejection) throw rejection.reason;
  return results;
}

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
    if (!job.enabled || job.kind === "reminder") return job;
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
export type SkillSourceRefresher = (watches: readonly SkillSourceWatch[], now: string, limit?: number) => Promise<{ watches: SkillSourceWatch[]; checked: number }>;

export async function runLocalSchedulePass(sql: Sql, now: string, workerId: string, readStop = readHaltState, environment: "local-worker" | "hosted-worker" = "local-worker", refreshSources: SkillSourceRefresher = refreshSkillSourceWatches): Promise<WorkerPass> {
  if (!sql.transaction) throw new Error("A schedule pass requires transactional storage.");
  const owners = await sql<{ user_id: string }>`select user_id from mind_snapshot`;
  const emptyAdmission = (): Record<ScheduleAdmissionOutcome, number> => ({ queued: 0, reconciled: 0, rejected: 0, deferred: 0, review: 0, skipped: 0 });
  const admission = emptyAdmission();
  const stopEntries = await mapWithConcurrency(owners, WORKER_OWNER_IO_CONCURRENCY,
    async owner => [owner.user_id, await readStop(owner.user_id)] as const);
  const stopStates = new Map<string, "on" | "off" | "unknown">(stopEntries);
  const sourceSnapshots = await mapWithConcurrency(owners, WORKER_OWNER_IO_CONCURRENCY, async owner => {
    if (stopStates.get(owner.user_id) !== "off") return { userId: owner.user_id, halted: true, watches: [] as SkillSourceWatch[], discovery: null };
    const snapshot = await updateOwnerWorkspace(sql, owner.user_id, current => ({
      result: {
        halted: current.halted,
        watches: environment === "hosted-worker" ? current.skillSources ?? [] : [],
        discovery: current.scheduleDiscovery?.settings.modelAssisted
          ? { chats: current.chats, schedules: current.schedules, scheduleDiscovery: current.scheduleDiscovery }
          : null,
      },
    }));
    return { userId: owner.user_id, halted: snapshot.halted, watches: snapshot.watches, discovery: snapshot.discovery };
  });
  const sourceCandidates = (environment === "hosted-worker" ? sourceSnapshots : [])
    .filter(snapshot => !snapshot.halted)
    .flatMap(snapshot => snapshot.watches.filter(watch => skillSourceDue(watch, now))
      .map(watch => ({ userId: snapshot.userId, watch })))
    .sort((a, b) => (a.watch.lastCheckedAt ?? "").localeCompare(b.watch.lastCheckedAt ?? ""))
    .slice(0, 6);
  const sourceUpdates = new Map<string, Map<string, SkillSourceWatch>>();
  await Promise.all(sourceCandidates.map(async ({ userId, watch }) => {
    const refreshed = await refreshSources([watch], now, 1);
    const updated = refreshed.watches[0];
    if (!updated) return;
    const map = sourceUpdates.get(userId) ?? new Map<string, SkillSourceWatch>();
    map.set(watch.id, updated);
    sourceUpdates.set(userId, map);
  }));
  const modelCandidates = sourceSnapshots.flatMap(snapshot => {
    if (snapshot.halted || !snapshot.discovery) return [];
    const indexed = refreshScheduleDiscovery({
      ...emptyWorkspace(),
      chats: snapshot.discovery.chats,
      schedules: snapshot.discovery.schedules,
      scheduleDiscovery: snapshot.discovery.scheduleDiscovery,
    }, now);
    const state = indexed.scheduleDiscovery!;
    const fingerprint = scheduleModelInputFingerprint(indexed);
    if (!fingerprint || (state.modelStatus === "ready" && state.modelReviewedFingerprint === fingerprint)) return [];
    if (!scheduleModelReviewDue(state, now)) return [];
    const lastAttempt = state.modelReviewedAt ? Date.parse(state.modelReviewedAt) : Number.NaN;
    return [{ userId: snapshot.userId, workspace: indexed, lastAttempt: Number.isFinite(lastAttempt) ? lastAttempt : 0 }];
  }).sort((a, b) => a.lastAttempt - b.lastAttempt).slice(0, 3);
  const modelUpdates = new Map<string, ScheduleModelAssistResult>();
  await Promise.all(modelCandidates.map(async candidate => {
    if (await readStop(candidate.userId) !== "off") return;
    const result = await modelAssistScheduleDiscovery(candidate.workspace, now, process.env, {
      authorizeSavedContext: () => assertOwnerMemoryDispatch(candidate.userId, true, sql),
    });
    if (!result.changed || !result.inputFingerprint || await readStop(candidate.userId) !== "off") return;
    modelUpdates.set(candidate.userId, result);
  }));
  const summary: WorkerPass = { owners: owners.length, ran: 0, failed: 0, skipped: 0, recovered: 0, admission, skillSourcesChecked: sourceCandidates.length, modelReviewsAttempted: modelCandidates.length };
  for (const owner of owners) {
    const stop = stopStates.get(owner.user_id) ?? "unknown";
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
      const pendingSourceUpdates = sourceUpdates.get(owner.user_id);
      const skillSources = pendingSourceUpdates
        ? (current.skillSources ?? []).map(watch => {
            const updated = pendingSourceUpdates.get(watch.id);
            if (!updated || updated.repository !== watch.repository || updated.path !== watch.path ||
              updated.importedCommit !== watch.importedCommit || updated.autoCheck !== watch.autoCheck) return watch;
            return updated;
          })
        : current.skillSources ?? [];
      const sourceChanged = skillSources.some((watch, index) => watch !== (current.skillSources ?? [])[index]);
      const sourceBase = sourceChanged ? { ...current, skillSources } : current;
      let discovered = refreshScheduleDiscovery(sourceBase, now);
      const modelUpdate = modelUpdates.get(owner.user_id);
      if (modelUpdate?.inputFingerprint && scheduleModelInputFingerprint(discovered) === modelUpdate.inputFingerprint) {
        discovered = { ...discovered, scheduleDiscovery: modelUpdate.state };
      }
      const discoveryChanged = discovered !== sourceBase;
      const workspaceChanged = sourceChanged || discoveryChanged;
      const heartbeat = { ...discovered, schedules: discovered.schedules.map(job => job.enabled && job.executionTarget === environment ? { ...job, workerId, workerHeartbeatAt: now } : job) };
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
      if (!active && !justAttempted && !heartbeatChanged && !workspaceChanged) return { result: { ran: 0, failed: 0, admission: passAdmission } };
      if (!active && !justAttempted && !heartbeatChanged && workspaceChanged) return { workspace: discovered, result: { ran: 0, failed: 0, admission: passAdmission } };
      const stepped = tickFleet({ ...due, runs: scheduledRuns }, { workerId, now, runtime: "scheduled-local", environment });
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
  if (environment === "hosted-worker") {
    try {
      const harvested = await runScheduledSkillForgeHarvest(sql, now);
      const sourceResults = harvested.sources ?? [];
      summary.skillForgeHarvest = harvested.skipped
        ? { skipped: true }
        : { skipped: false, version: harvested.version, sourceCount: sourceResults.length, sourceFailures: sourceResults.filter(source => !source.ok).length };
    } catch {
      // Catalog harvesting is independent of schedules. Its failure must not
      // suppress the worker's other completed work or claim a catalog update.
      summary.skillForgeHarvest = { skipped: true };
    }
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
        const modelCount = run.stepResults?.filter(result => result.tool === "model" && result.status === "success").length ?? policy.modelCallsUsed;
        if (run.plan[run.step]?.tool === "model" && modelCount >= policy.maxModelCalls) {
          return { ...run, state: "paused" as const, workerId: null, leaseUntil: null,
            persistent: { ...policy, modelCallsUsed: modelCount, pauseReason: "model_call_limit" as const, lastCheckpointAt: now },
            error: "Persistent model-call limit reached. Review the task before authorizing more calls.", updatedAt: now };
        }
        return { ...run, persistent: { ...policy, modelCallsUsed: modelCount } };
      });
      const active = eligible.filter(run => run.persistent?.enabled && run.executionTarget === "hosted-worker" && !terminal.has(run.state) && run.state !== "paused");
      const beforeById = new Map(active.map(run => [run.id, run]));
      const stepped = tickFleet({ ...current, runs: active }, { workerId, now, runtime: "scheduled-local", environment: "hosted-worker" });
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
      summary.modelsDispatched++;
      summary.ran++;
      await updateOwnerWorkspace(sql, owner.user_id, current => ({
        workspace: { ...current, runs: current.runs.map(item => item.id === run.id && item.persistent
          ? { ...item, persistent: { ...item.persistent,
              modelCallsUsed: item.stepResults?.filter(step => step.tool === "model" && step.status === "success").length ?? item.persistent.modelCallsUsed,
              lastCheckpointAt: now } }
          : item) },
        result: undefined,
      }));
    }
  }
  return summary;
}
