import assert from "node:assert/strict";
import { test } from "node:test";
import { addAgentFromTemplate, addSchedule, clearFinishedRuns, enqueueRun, runDueSchedules, tickFleet, type AgentRun, type ScheduleJob } from "./fleet.ts";
import { emptyWorkspace, normalizeWorkspace } from "./workspace.ts";

const NOW = "2026-11-30T12:00:00.000Z";
const DUE = "2026-11-30T08:00:00.000Z";
const at = (h: number) => new Date(Date.UTC(2026, 10, 30, h)).toISOString();

function setup(options: Partial<ScheduleJob> = {}) {
  const made = addAgentFromTemplate(emptyWorkspace(), "Documents", NOW);
  if (!made.ok) throw new Error(made.error);
  const scheduled = addSchedule(made.ws, "Recurring fixture", made.agent.id, 60, NOW);
  if (!scheduled.ok) throw new Error(scheduled.error);
  const queued = enqueueRun(scheduled.ws, made.agent.id, "Recurring fixture", NOW);
  if (!queued.ok) throw new Error(queued.error);
  const job: ScheduleJob = { ...scheduled.ws.schedules[0]!, nextRunAt: DUE, executionTarget: "hosted-worker", clockHour: null, clockMinute: null, timeZone: "UTC", timing: "fixed_rate", missedPolicy: "all", overlapPolicy: "parallel", maxParallel: 2, ...options };
  const seed = queued.run;
  const run = (id: string, fields: Partial<AgentRun> = {}): AgentRun => ({ ...seed, id, ...fields });
  return { job, run, ws: { ...scheduled.ws, schedules: [job] } };
}

const roundtrip = (ws: ReturnType<typeof emptyWorkspace>) => normalizeWorkspace(JSON.parse(JSON.stringify(ws)));

test("V-002: catch-up admission enforces capacity on every execution target", () => {
  for (const target of ["browser", "local-worker", "hosted-worker"] as const) {
    const { ws } = setup({ executionTarget: target });
    const result = runDueSchedules(ws, NOW, target);
    assert.equal(result.runs.length, 2);
    assert.equal(result.schedules[0]?.nextRunAt, at(10));
    assert.equal(result.schedules[0]?.occurrences?.length, 2);
    assert.equal(result.schedules[0]?.enabled, true);
  }
});

test("V-002: active root counts even without display receipt; child does not count twice", () => {
  const { ws, job, run } = setup();
  const root = run("old-root", { scheduleId: job.id, state: "waiting_approval" });
  const child = run("child", { scheduleId: job.id, parentId: root.id, depth: 1, state: "running" });
  const result = runDueSchedules({ ...ws, runs: [root, child] }, NOW, "hosted-worker");
  assert.equal(result.runs.length, 3);
  assert.equal(result.schedules[0]?.nextRunAt, at(9));
});

test("V-002: serial queue waits; normalized restart admits newly available slots only", () => {
  for (const overlapPolicy of ["queue", "wait"] as const) {
    const { ws } = setup({ overlapPolicy });
    const first = runDueSchedules(ws, NOW, "hosted-worker");
    assert.equal(first.runs.length, 1);
    assert.equal(first.schedules[0]?.nextRunAt, at(9));
    const replay = runDueSchedules(roundtrip(first), NOW, "hosted-worker");
    assert.equal(replay.runs.length, 1);
    const completed = { ...replay, runs: replay.runs.map(run => ({ ...run, state: "completed" as const })) };
    const next = runDueSchedules(completed, NOW, "hosted-worker");
    assert.equal(next.runs.length, 2);
    assert.equal(new Set(next.runs.map(run => run.id)).size, 2);
    assert.equal(next.schedules[0]?.nextRunAt, at(10));
    assert.equal(next.schedules[0]?.occurrences?.length, 2);
  }
});

test("V-002: unrelated unresolved run cannot consume another schedule's capacity", () => {
  const { ws, run } = setup();
  const other = run("other", { scheduleId: "other-job", state: "running", stopDispatchOutcome: "outcome_unknown" });
  const result = runDueSchedules({ ...ws, runs: [other] }, NOW, "hosted-worker");
  assert.equal(result.runs.length, 3);
  assert.equal(result.schedules[0]?.nextRunAt, at(10));
});

test("V-003: full history is recoverable backpressure, never implicit deletion", () => {
  const { ws, run } = setup({ missedPolicy: "latest" });
  const history = Array.from({ length: 200 }, (_, i) => run("old-" + i, { state: "completed" }));
  const result = runDueSchedules({ ...ws, runs: history }, NOW, "hosted-worker");
  assert.equal(result.schedules[0]?.enabled, true);
  assert.match(result.schedules[0]?.lastError ?? "", /history is full/);
  assert.equal(result.schedules[0]?.nextRunAt, NOW);
  assert.deepEqual(result.runs.map(run => run.id), history.map(run => run.id));
  const resumed = runDueSchedules(clearFinishedRuns(roundtrip(result), ["old-0"]), NOW, "hosted-worker");
  assert.equal(resumed.runs.length, 200);
  assert.equal(resumed.schedules[0]?.occurrences?.length, 1);
  assert.equal(resumed.schedules[0]?.nextRunAt, at(13));
  assert.equal(resumed.schedules[0]?.lastError, "");
});

test("V-004: partial admission keeps its receipt and first unadmitted occurrence", () => {
  const { ws, run } = setup();
  const history = Array.from({ length: 199 }, (_, i) => run("old-" + i, { state: "completed" }));
  const first = runDueSchedules({ ...ws, runs: history }, NOW, "hosted-worker");
  const receipt = first.schedules[0]?.occurrences?.[0];
  assert.ok(receipt?.runId);
  assert.ok(first.runs.some(run => run.id === receipt.runId));
  assert.equal(first.schedules[0]?.lastQueuedRunId, receipt.runId);
  assert.equal(first.schedules[0]?.nextRunAt, at(9));
  assert.equal(first.schedules[0]?.enabled, true);
  const restarted = roundtrip(first);
  assert.equal(restarted.schedules[0]?.occurrences?.[0]?.runId, receipt.runId);
  const retry = runDueSchedules(restarted, NOW, "hosted-worker");
  assert.equal(retry.runs.length, 200);
  assert.equal(retry.schedules[0]?.occurrences?.length, 1);
  assert.equal(retry.schedules[0]?.nextRunAt, at(9));
});

test("V-004: existing deterministic run repairs missing receipt even with wait or skip policy", () => {
  for (const overlapPolicy of ["wait", "skip"] as const) {
    const { ws, job, run } = setup({ overlapPolicy });
    const old = run("scheduled:" + job.id + ":" + DUE, { state: "running" });
    const result = runDueSchedules({ ...ws, runs: [old] }, NOW, "hosted-worker");
    assert.equal(result.runs.length, 1);
    assert.equal(result.schedules[0]?.occurrences?.[0]?.runId, old.id);
    assert.equal(result.schedules[0]?.nextRunAt, at(9));
  }
});

test("schedule guards: halt, unknown terminal outcome and target mismatch remain enforced", () => {
  const { ws, job, run } = setup();
  const stopped = { ...ws, halted: true };
  assert.equal(runDueSchedules(stopped, NOW, "hosted-worker"), stopped);
  assert.equal(runDueSchedules(ws, NOW, "browser"), ws);
  const uncertain = run("unknown", { scheduleId: job.id, state: "canceled", stopDispatchOutcome: "outcome_unknown" });
  const result = runDueSchedules({ ...ws, runs: [uncertain] }, NOW, "hosted-worker");
  assert.equal(result.runs.length, 1);
  assert.match(result.schedules[0]?.lastError ?? "", /unresolved outcome/);
  assert.equal(result.schedules[0]?.nextRunAt, DUE);
});

test("schedule guards: latest and skip retain original meaning", () => {
  const latest = setup({ missedPolicy: "latest" });
  const once = runDueSchedules(latest.ws, NOW, "hosted-worker");
  assert.equal(once.runs.length, 1);
  assert.equal(once.schedules[0]?.nextRunAt, at(13));
  const skip = setup({ overlapPolicy: "skip" });
  const prev = skip.run("previous", { scheduleId: skip.job.id, state: "running" });
  const skipped = runDueSchedules({ ...skip.ws, runs: [prev] }, NOW, "hosted-worker");
  assert.equal(skipped.runs.length, 1);
  assert.equal(skipped.schedules[0]?.occurrences?.[0]?.state, "skipped");
  assert.equal(skipped.schedules[0]?.nextRunAt, at(13));
});

test("V-002 legacy deterministic root keeps capacity and unresolved outcome after cursor advancement and restart", () => {
  const { ws, job, run } = setup({ maxParallel: 1 });
  for (const id of ["scheduled:" + job.id + ":" + at(7), "scheduled:" + job.id + ":2026-11-30T08:00:00+01:00"]) {
    const root = run(id, { state: "running" });
    const busy = runDueSchedules(roundtrip({ ...ws, runs: [root] }), NOW, "hosted-worker");
    assert.equal(busy.runs.length, 1);
    assert.equal(busy.schedules[0]?.nextRunAt, DUE);
    const uncertain = runDueSchedules(roundtrip({ ...ws, runs: [{ ...root, state: "canceled", stopDispatchOutcome: "outcome_unknown" }] }), NOW, "hosted-worker");
    assert.equal(uncertain.runs.length, 1);
    assert.match(uncertain.schedules[0]?.lastError ?? "", /unresolved outcome/);
  }
});

test("V-002 orphan legacy child fences its occurrence; active child holds one slot after root completion", () => {
  const { ws, job, run } = setup({ overlapPolicy: "queue" });
  const rootId = "scheduled:" + job.id + ":" + at(7);
  const child = run("legacy-child", { parentId: rootId, depth: 1, state: "running" });
  const busy = runDueSchedules(roundtrip({ ...ws, runs: [run(rootId, { state: "completed" }), child] }), NOW, "hosted-worker");
  assert.equal(busy.runs.length, 2);
  assert.equal(busy.schedules[0]?.nextRunAt, DUE);
  const uncertain = runDueSchedules(roundtrip({ ...ws, runs: [{ ...child, state: "canceled", stopDispatchOutcome: "outcome_unknown" }] }), NOW, "hosted-worker");
  assert.equal(uncertain.runs.length, 1);
  assert.match(uncertain.schedules[0]?.lastError ?? "", /unresolved outcome/);
});

test("V-002 explicit identity wins, malformed dates and unrelated prefixes do not consume capacity", () => {
  const { ws, job, run } = setup({ maxParallel: 1 });
  const unrelated = [
    run("scheduled:" + job.id + "-other:" + at(7), { state: "running" }),
    run("scheduled:" + job.id + ":invalid", { state: "canceled", stopDispatchOutcome: "outcome_unknown" }),
    run("scheduled:" + job.id + ":2026-02-30T08:00:00.000Z", { state: "canceled", stopDispatchOutcome: "outcome_unknown" }),
    run("scheduled:" + job.id + ":" + at(6), { scheduleId: "other", state: "completed" }),
    run("foreign-child", { parentId: "scheduled:" + job.id + ":" + at(6), depth: 1, state: "canceled", stopDispatchOutcome: "outcome_unknown" }),
  ];
  const result = runDueSchedules(roundtrip({ ...ws, runs: unrelated }), NOW, "hosted-worker");
  assert.equal(result.runs.length, unrelated.length + 1);
  assert.equal(result.schedules[0]?.nextRunAt, at(9));
});

test("V-002 deterministic ID with conflicting explicit ownership is never adopted", () => {
  const { ws, job, run } = setup({ overlapPolicy: "queue" });
  const collision = run("scheduled:" + job.id + ":" + DUE, { scheduleId: "other", state: "running" });
  const result = runDueSchedules(roundtrip({ ...ws, runs: [collision] }), NOW, "hosted-worker");
  assert.equal(result.runs.length, 1);
  assert.equal(result.schedules[0]?.nextRunAt, DUE);
  assert.equal(result.schedules[0]?.occurrences?.length, 0);
  assert.match(result.schedules[0]?.lastError ?? "", /identity conflicts/);
});

test("V-002 ambiguous receipt ownership fences admission and worker execution", () => {
  const { ws, job, run } = setup({ overlapPolicy: "queue" });
  const legacy = run("ambiguous-root", { state: "queued" });
  const saved = roundtrip({ ...ws, runs: [legacy], schedules: [
    { ...job, lastQueuedRunId: legacy.id },
    { ...job, id: "other", enabled: false, lastQueuedRunId: legacy.id },
  ] });
  const result = runDueSchedules(saved, NOW, "hosted-worker");
  assert.equal(result.runs.length, 1);
  assert.match(result.schedules[0]?.lastError ?? "", /ownership is ambiguous/);
  for (const environment of ["browser", "local-worker", "hosted-worker"] as const) {
    const ignored = tickFleet(saved, { now: NOW, workerId: "fixture", environment });
    assert.deepEqual(ignored.runs, saved.runs);
  }
});

test("V-002 worker target follows explicit identity instead of misleading legacy prefix", () => {
  const { ws, job, run } = setup({ executionTarget: "browser" });
  const root = run("scheduled:" + job.id + ":" + at(7), { scheduleId: "other", state: "queued" });
  const saved = roundtrip({ ...ws, runs: [root], schedules: [
    job, { ...job, id: "other", enabled: false, executionTarget: "hosted-worker" },
  ] });
  const ignored = tickFleet(saved, { now: NOW, workerId: "browser", environment: "browser" });
  assert.deepEqual(ignored.runs, saved.runs);
});

test("V-003: terminal completion cannot erase pending history admission after normalized restart", () => {
  const { ws, run } = setup({ missedPolicy: "latest", lastQueuedRunId: "prior" });
  const prior = run("prior", { state: "completed", updatedAt: NOW, result: "Fixture result", verification: { state: "verified", detail: "Synthetic result" } });
  const history = [prior, ...Array.from({ length: 199 }, (_, i) => run("old-" + i, { state: "completed" }))];
  const due = roundtrip(runDueSchedules({ ...ws, runs: history }, NOW, "hosted-worker"));
  assert.match(due.schedules[0]?.lastAdmissionError ?? "", /history is full/);
  const stepped = tickFleet(due, { now: NOW, workerId: "fixture", environment: "hosted-worker" });
  const job = stepped.schedules[0]!;
  assert.equal(job.lastStatus, "ran");
  assert.equal(job.lastVerification, "verified");
  assert.equal(job.lastExecutionError, "");
  assert.match(job.lastError, /history is full/);
  assert.match(job.lastAdmissionError ?? "", /history is full/);
  assert.equal(job.nextRunAt, NOW);
  assert.equal(stepped.runs.length, 200);
  const restarted = roundtrip(stepped);
  assert.equal(restarted.schedules[0]?.lastAdmissionError, job.lastAdmissionError);
  assert.equal(tickFleet(restarted, { now: NOW, workerId: "fixture", environment: "hosted-worker" }), restarted);
  const resumed = runDueSchedules(clearFinishedRuns(restarted, ["old-0"]), NOW, "hosted-worker");
  assert.equal(resumed.schedules[0]?.lastAdmissionError, "");
  assert.equal(resumed.schedules[0]?.lastError, "");
  assert.equal(resumed.schedules[0]?.nextRunAt, at(13));
  assert.equal(resumed.runs.length, 200);
});

test("V-003: prior failed execution and unresolved next admission retain separate evidence", () => {
  const { ws, job, run } = setup({ lastQueuedRunId: "prior" });
  const prior = run("prior", { state: "failed", error: "Fixture execution failure", updatedAt: NOW });
  const uncertain = run("uncertain", { state: "failed", scheduleId: job.id, stopDispatchOutcome: "outcome_unknown" });
  const due = runDueSchedules({ ...ws, runs: [prior, uncertain] }, NOW, "hosted-worker");
  const stepped = tickFleet(roundtrip(due), { now: NOW, workerId: "fixture", environment: "hosted-worker" });
  const saved = stepped.schedules[0]!;
  assert.match(saved.lastAdmissionError ?? "", /unresolved outcome/);
  assert.match(saved.lastError, /unresolved outcome/);
  assert.equal(saved.lastExecutionError, "Fixture execution failure");
  assert.equal(saved.lastStatus, "failed");
  assert.equal(saved.nextRunAt, DUE);
  assert.equal(stepped.runs.length, 2);
});

test("V-003: a successful policy skip clears prior admission status; legacy status is not relabeled", () => {
  const { ws, job, run } = setup({ overlapPolicy: "skip", lastAdmissionError: "Waiting for the previous scheduled run.", lastError: "Waiting for the previous scheduled run." });
  const active = run("active", { state: "running", scheduleId: job.id });
  const skipped = runDueSchedules({ ...ws, runs: [active] }, NOW, "hosted-worker");
  assert.equal(skipped.schedules[0]?.lastAdmissionError, "");
  assert.equal(skipped.schedules[0]?.lastError, "");
  assert.equal(skipped.schedules[0]?.occurrences?.[0]?.state, "skipped");
  const prior = run("legacy-prior", { state: "completed", updatedAt: NOW });
  const legacy = roundtrip({ ...ws, schedules: [{ ...job, lastAdmissionError: undefined, lastExecutionError: undefined, lastError: "Historical saved status", lastQueuedRunId: prior.id }], runs: [prior] });
  const stepped = tickFleet(legacy, { now: NOW, workerId: "fixture", environment: "hosted-worker" });
  assert.equal(stepped.schedules[0]?.lastError, "Historical saved status");
  assert.equal(stepped.schedules[0]?.lastAdmissionError, undefined);
  assert.equal(stepped.schedules[0]?.lastExecutionError, "");
});

test("V-003 / AA112: cleanup preserves legacy ownership and unresolved delegated work", () => {
  const { ws, run } = setup({ lastQueuedRunId: "legacy-root", overlapPolicy: "queue", missedPolicy: "latest" });
  const root = run("legacy-root", { state: "completed" });
  const child = run("legacy-child", { state: "failed", parentId: root.id, depth: 1, stopDispatchOutcome: "outcome_unknown" });
  const sibling = run("known-sibling", { state: "completed", parentId: root.id, depth: 1 });
  const unrelated = run("unrelated", { state: "completed" });
  const initial = roundtrip({ ...ws, runs: [root, child, sibling, unrelated] });
  const cleaned = clearFinishedRuns(initial, [root.id, child.id, sibling.id, unrelated.id]);
  assert.deepEqual(cleaned.runs.map(item => item.id), [root.id, child.id, sibling.id]);
  assert.equal(cleaned.schedules[0]?.lastQueuedRunId, root.id);
  const due = runDueSchedules(roundtrip(cleaned), NOW, "hosted-worker");
  assert.equal(due.runs.length, 3);
  assert.match(due.schedules[0]?.lastAdmissionError ?? "", /unresolved outcome/);
  assert.equal(due.schedules[0]?.nextRunAt, DUE);
});

test("V-003 / AA112: active child and unresolved parent protect the connected delegation group", () => {
  const { ws, run } = setup();
  const root = run("root", { state: "completed" });
  const child = run("child", { parentId: root.id, depth: 1, state: "running" });
  const sibling = run("sibling", { parentId: root.id, depth: 1, state: "completed" });
  const other = run("other", { state: "completed" });
  const active = { ...ws, runs: [root, child, sibling, other] };
  assert.deepEqual(clearFinishedRuns(active, [root.id, sibling.id, other.id]).runs.map(item => item.id), [root.id, child.id, sibling.id]);
  const unknownParent = { ...active, runs: [
    { ...root, state: "failed" as const, modelOperation: { id: "fixture-model", state: "uncertain" as const, provider: "fixture" } },
    { ...child, state: "completed" as const }, sibling, other,
  ] };
  assert.deepEqual(clearFinishedRuns(unknownParent, [child.id, sibling.id, other.id]).runs.map(item => item.id), [root.id, child.id, sibling.id]);
  const resolved = { ...active, runs: [root, { ...child, state: "completed" as const }, sibling, other] };
  assert.deepEqual(clearFinishedRuns(resolved, [root.id, child.id, sibling.id]).runs.map(item => item.id), [other.id]);
});
