import assert from "node:assert/strict";
import { test } from "node:test";
import { addAgentFromTemplate, approveRunAction, enqueueRun, claimFleetModelStep, completeFleetModelStep, pauseRun, resumeRun, cancelRun, tickFleet, hasUnresolvedRunOutcome } from "./fleet.ts";
import { emptyWorkspace } from "./workspace.ts";
import type { Workspace } from "./types.ts";

const at = new Date().toISOString();
const later = new Date(Date.now() + 60_000).toISOString();
function fixture() {
  const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", at);
  if (!made.ok) throw Error(made.error);
  made.ws.agents[0] = { ...made.ws.agents[0]!, tools: ["model"], chatProvider: "gemini" };
  const queued = enqueueRun(made.ws, made.agent.id, "Return a fixture answer", at);
  if (!queued.ok) throw Error(queued.error);
  const requested = tickFleet(queued.ws, { now: at, workerId: "fixture-approval" });
  const pending = requested.runs.find(run => run.id === queued.run.id)?.pendingApproval;
  if (!pending) throw Error("The model step did not request approval.");
  const approved = approveRunAction(requested, queued.run.id, pending.id, at);
  const claimed = claimFleetModelStep(approved, queued.run.id, "fixture-operation", at);
  if (!claimed.ok) throw Error(claimed.error);
  const row = (ws: Workspace) => ws.runs.find(run => run.id === queued.run.id)!;
  return { ...claimed, row, id: queued.run.id };
}
const success = { ok: true, text: "Verified fixture result", provider: "gemini", model: "fixture", dispatched: true };
const uncertain = { ok: false, error: "Outcome unknown", provider: "gemini", dispatched: true };
const unsent = { ...uncertain, error: "Not sent", dispatched: false };

test("AMOS-ORCH-001 late verified model receipt never resumes paused work", () => {
  const f = fixture();
  const paused = pauseRun(f.ws, f.id);
  assert.equal(f.row(paused).state, "paused");
  assert.equal(f.row(resumeRun(paused, f.id)).state, "paused");
  const completed = completeFleetModelStep(paused, f.request, success, later);
  const run = f.row(completed);
  assert.equal(run.state, "paused");
  assert.equal(run.step, f.row(paused).step + 1);
  assert.equal(run.stepResults?.length, 1);
  assert.equal(run.stepResults?.[0]?.receipt?.operationId, f.request.operationId);
  assert.equal(run.modelOperation?.state, "completed");
  assert.equal(hasUnresolvedRunOutcome(run), false);
  assert.deepEqual(completeFleetModelStep(completed, f.request, success, later), completed);
  const reloaded = JSON.parse(JSON.stringify(completed)) as Workspace;
  const ticked = tickFleet(reloaded, { now: later, workerId: "fixture-worker" });
  assert.equal(f.row(ticked).state, "paused");
  assert.equal(f.row(ticked).step, run.step);
  assert.equal(f.row(resumeRun(ticked, f.id)).state, "queued");
});

test("AMOS-ORCH-001 uncertain model outcome retains pause and prevents explicit resume", () => {
  const f = fixture();
  const paused = pauseRun(f.ws, f.id);
  const completed = completeFleetModelStep(paused, f.request, uncertain, later);
  const run = f.row(completed);
  assert.equal(run.state, "paused");
  assert.equal(run.step, f.row(paused).step);
  assert.equal(run.modelOperation?.state, "uncertain");
  assert.equal(hasUnresolvedRunOutcome(run), true);
  assert.equal(f.row(resumeRun(completed, f.id)).state, "paused");
  assert.equal(claimFleetModelStep(completed, f.id, "fixture-retry", later).ok, false);
});

test("AMOS-ORCH-001 known-unsent model outcome retains pause until review", () => {
  const f = fixture();
  const paused = pauseRun(f.ws, f.id);
  const completed = completeFleetModelStep(paused, f.request, unsent, later);
  const run = f.row(completed);
  assert.equal(run.state, "paused");
  assert.equal(run.step, f.row(paused).step);
  assert.equal(run.modelOperation, undefined);
  assert.equal(hasUnresolvedRunOutcome(run), false);
  assert.equal(claimFleetModelStep(completed, f.id, "fixture-retry", later).ok, false);
  const resumed = resumeRun(completed, f.id);
  assert.equal(f.row(resumed).state, "queued");
  // The known-unsent attempt consumed its one-use grant. Resuming the run
  // must not silently reuse that grant; a fresh review is required.
  assert.equal(claimFleetModelStep(resumed, f.id, "fixture-retry", later).ok, false);
  const reviewed = tickFleet(resumed, { now: later, workerId: "fixture-review" });
  const pending = f.row(reviewed).pendingApproval;
  assert.ok(pending);
  assert.equal(pending.state, "requested");
  const reapproved = approveRunAction(reviewed, f.id, pending.id, later);
  assert.equal(claimFleetModelStep(reapproved, f.id, "fixture-retry", later).ok, true);
});

test("AMOS-ORCH-001 wrong operation, cancellation and normal completion keep their original behavior", () => {
  const f = fixture();
  const paused = pauseRun(f.ws, f.id);
  assert.deepEqual(completeFleetModelStep(paused, { ...f.request, operationId: "other" }, success, later), paused);
  const canceled = cancelRun(paused, f.id, later);
  const stopped = completeFleetModelStep(canceled, f.request, success, later);
  assert.equal(f.row(stopped).state, "canceled");
  assert.equal(f.row(stopped).stopDispatchOutcome, "confirmed_result");
  assert.equal(f.row(stopped).stepResults?.length, 1);
  assert.equal(f.row(completeFleetModelStep(f.ws, f.request, success, later)).state, "queued");
});
