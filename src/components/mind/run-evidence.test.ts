import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { emptyWorkspace } from "../../lib/mind/workspace.ts";
import { addAgentFromTemplate, enqueueRun, fleetRunMatchesSearch, isFleetRunAttentionRequired, mergeFleetReconciliationResult, selectFleetRunHistory } from "../../lib/mind/fleet.ts";

const hooks = registerHooks({ load(url, context, next) {
  if (url.endsWith("/run-evidence.tsx")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText };
  return next(url, context);
} });
const { RunCapacityNotice, RunCountsView, RunEvidence, RunReconciliationEvidence } = await import("./run-evidence.tsx");
hooks.deregister();

test("AA020/021/023 real run evidence markup separates local completion, objective proof and cancellation", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Read projects"); assert(created.ok);
  const run = { ...created.run, state: "completed" as const, executionRuntime: "browser-local" as const, completion: { execution: "finished" as const, objective: "unverified" as const, evidence: ["fixture result"] }, cancellation: { requestedAt: "2026-01-01T00:00:00Z", acknowledgedAt: "2026-01-01T00:00:01Z", scope: "local-worker" as const } };
  const html = renderToStaticMarkup(createElement(RunEvidence, { run }));
  assert.match(html, /Browser local worker/); assert.match(html, /Planned local steps finished/); assert.match(html, /Unverified/); assert.match(html, /Completed results remain/); assert.match(html, /Agent revision/);
});
test("AA107 real count markup includes paused, approval work, and terminal uncertain outcomes", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Read projects"); assert(created.ok);
  const pending = ["queued", "waiting_approval", "waiting_external", "cancel_requested", "paused"].map((state, index) => ({ ...created.run, id: `fixture-${index}`, state: state as typeof created.run.state }));
  const canceledUnknown = {
    ...created.run, id: "fixture-canceled-unknown", state: "canceled" as const,
    modelOperation: { id: "fleet:fixture-uncertain", state: "uncertain" as const, provider: "gemini" },
  };
  const now = "2026-04-01T12:00:00.000Z";
  const liveLease = { ...created.run, id: "fixture-live-lease", state: "running" as const, workerId: "worker", leaseUntil: "2026-04-01T12:01:00.000Z" };
  const html = renderToStaticMarkup(createElement(RunCountsView, { runs: [...pending, canceledUnknown, liveLease], now }));
  assert.match(html, /Active \(max 8\)<\/dt><dd[^>]*>2<\/dd>/);
  assert.match(html, /Queued<\/dt><dd[^>]*>1<\/dd>/);
  assert.match(html, /Waiting for approval/); assert.match(html, /Cancellation pending/);
  assert.match(html, /Terminal uncertain<\/dt><dd[^>]*>1<\/dd>/);
  assert.match(html, /Unresolved total<\/dt><dd[^>]*>7<\/dd>/);
  const panel = readFileSync(new URL("./fleet-panels.tsx", import.meta.url), "utf8");
  assert.match(panel, /<RunCountsView runs=\{ws\.runs\} now=\{capacityAsOf\} \/>/);
  assert.match(panel, /<RunCapacityNotice runs=\{ws\.runs\} now=\{capacityAsOf\} \/>/);
});

test("Runs explains workspace backpressure when all eight active slots are occupied", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Read projects"); assert(created.ok);
  const now = "2026-04-01T12:00:00.000Z";
  const active = Array.from({ length: 8 }, (_, index) => ({
    ...created.run, id: `active-${index}`, state: "running" as const, leaseUntil: "2026-04-01T12:01:00.000Z",
  }));
  const queued = { ...created.run, id: "backlogged-run", state: "queued" as const };
  const html = renderToStaticMarkup(createElement(RunCapacityNotice, { runs: [...active, queued], now }));
  assert.match(html, /Workspace active-run capacity is 8 of 8/);
  assert.match(html, /1 queued run remains pending/);
  assert.match(html, /unresolved model or external outcomes/);
  assert.equal(renderToStaticMarkup(createElement(RunCapacityNotice, { runs: [...active.slice(0, 7), queued], now })), "");
});

test("AA108 Needs attention surfaces unresolved canceled and paused runs without keeping settled history", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Read projects"); assert(created.ok);
  const stepId = created.run.plan[0]!.id;
  const canceledUnknown = {
    ...created.run, id: "canceled-unknown", state: "canceled" as const, stopDispatchOutcome: "outcome_unknown" as const,
    externalOperation: { id: "external:uncertain", stepId, state: "unknown" as const, startedAt: "2026-01-01T00:00:00Z" },
  };
  const pausedUncertain = {
    ...created.run, id: "paused-uncertain", state: "paused" as const,
    modelOperation: { id: "model:uncertain", state: "uncertain" as const, provider: "gemini" },
  };
  const waitingApproval = { ...created.run, id: "waiting-approval", state: "waiting_approval" as const };
  const settledCanceled = { ...created.run, id: "settled-canceled", state: "canceled" as const, stopDispatchOutcome: "not_dispatched" as const };
  const queued = { ...created.run, id: "queued" };
  const visible = [canceledUnknown, pausedUncertain, waitingApproval, settledCanceled, queued]
    .filter(isFleetRunAttentionRequired).map(run => run.id);
  assert.deepEqual(visible, ["canceled-unknown", "paused-uncertain", "waiting-approval"]);
  const panel = readFileSync(new URL("./fleet-panels.tsx", import.meta.url), "utf8");
  assert.match(panel, /const needsAttention = ws\.runs\.filter\(isFleetRunAttentionRequired\)/);
});

test("AA110 focused run history preserves the active attention and search filters", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Review quarterly invoice"); assert(created.ok);
  const settled = { ...created.run, id: "settled-focused-run", state: "completed" as const };
  const unresolved = {
    ...created.run, id: "unresolved-attention-run", state: "canceled" as const,
    stopDispatchOutcome: "outcome_unknown" as const,
    externalOperation: { id: "external:unresolved", stepId: created.run.plan[0]!.id, state: "unknown" as const, startedAt: "2026-01-01T00:00:00Z" },
  };
  const before = JSON.stringify([settled, unresolved]);
  const attention = selectFleetRunHistory([settled, unresolved], "attention", "", settled.id);
  assert.deepEqual(attention.map(run => run.id), [unresolved.id]);
  const all = selectFleetRunHistory([settled, unresolved], "all", "", settled.id);
  assert.deepEqual(all.map(run => run.id), [settled.id, unresolved.id]);
  assert.deepEqual(selectFleetRunHistory([settled, unresolved], "all", "no-such-run", settled.id), []);
  assert.equal(JSON.stringify([settled, unresolved]), before);
  const panel = readFileSync(new URL("./fleet-panels.tsx", import.meta.url), "utf8");
  assert.match(panel, /selectFleetRunHistory\(ws\.runs, runFilter, runSearch, focusRunId/);
});

test("Fleet reconciliation controls use the shared external-operation eligibility guard", () => {
  const panel = readFileSync(new URL("./fleet-panels.tsx", import.meta.url), "utf8");
  assert.match(panel, /isFleetExternalReconciliationCandidate\(run\)/);
});

test("saved reconciliation evidence renders exact model outcome and timestamps without expanding History", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Review reconciliation evidence"); assert(created.ok);
  const at = "2026-12-16T12:03:00.000Z";
  const outcomes = [
    { id: "model:confirmed-not-sent", state: "reconciled_not_sent" as const, disposition: "confirmed_not_sent" as const, label: "confirmed not sent" },
    { id: "model:dispatched-no-result", state: "reconciled_dispatched" as const, disposition: "confirmed_dispatched_no_result" as const, label: "confirmed dispatched no result" },
  ];
  for (const outcome of outcomes) {
    const run = { ...created.run, modelOperation: { id: outcome.id, state: outcome.state, provider: "gemini", reconciliation: { disposition: outcome.disposition, at } } };
    const html = renderToStaticMarkup(createElement(RunReconciliationEvidence, { run }));
    assert.ok(html.includes(`<code class="break-all">${outcome.id}</code>`), html);
    assert.ok(html.includes(`owner reconciled as ${outcome.label}`), html);
    assert.ok(html.includes(`datetime="${at}"`) || html.includes(`dateTime="${at}"`), html);
    assert.match(html, /<time[^>]*>[^<]+<\/time>/);
    assert.doesNotMatch(html, /<details/);
  }

  const currentStep = created.run.plan[0]!;
  const externalRun = { ...created.run, externalOperation: {
    id: "external:owner-reconciled", stepId: currentStep.id, state: "reconciled_dispatched" as const, startedAt: at, finishedAt: at,
    reconciliation: { disposition: "confirmed_dispatched_no_result" as const, at },
  } };
  const externalHtml = renderToStaticMarkup(createElement(RunReconciliationEvidence, { run: externalRun }));
  assert.ok(externalHtml.includes("External operation"));
  assert.ok(externalHtml.includes("external:owner-reconciled"));
  assert.ok(externalHtml.includes("owner reconciled as confirmed dispatched no result"));

  const retriedRun = { ...created.run, modelOperation: { id: "model:current-retry", provider: "gemini", state: "claimed" as const } };
  const priorEvents = [
    { id: "previous-model-resolution", runId: retriedRun.id, at, kind: "model_outcome_reconciled", detail: "model:previous-attempt · confirmed_dispatched_no_result" },
    { id: "previous-external-resolution", runId: retriedRun.id, at: "2026-12-16T12:04:00.000Z", kind: "external_operation_reconciled", detail: "external:previous-attempt · confirmed_not_sent" },
    { id: "another-runs-resolution", runId: "another-run", at, kind: "external_operation_reconciled", detail: "external:other-run · confirmed_not_sent" },
  ];
  const retryHtml = renderToStaticMarkup(createElement(RunReconciliationEvidence, { run: retriedRun, events: priorEvents }));
  assert.ok(retryHtml.includes("Previous model operation"));
  assert.ok(retryHtml.includes("model:previous-attempt"));
  assert.ok(retryHtml.includes("owner reconciled as confirmed dispatched no result"));
  assert.ok(retryHtml.includes("Previous external operation"));
  assert.ok(retryHtml.includes("external:previous-attempt"));
  assert.ok(retryHtml.includes("owner reconciled as confirmed not sent"));
  assert.ok(!retryHtml.includes("external:other-run"));
  assert.doesNotMatch(retryHtml, /<details/);
});

test("AA111 saved-run search matches readable reconciliation outcomes and saved timestamps", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Review reconciliation evidence"); assert(created.ok);
  const at = "2026-12-16T12:03:00.000Z";
  const modelRun = { ...created.run, modelOperation: {
    id: "model:searchable", provider: "gemini", state: "reconciled_dispatched" as const,
    reconciliation: { disposition: "confirmed_dispatched_no_result" as const, at },
  } };
  const externalRun = { ...created.run, externalOperation: {
    id: "external:searchable", stepId: created.run.plan[0]!.id, state: "reconciled_not_sent" as const,
    startedAt: at, finishedAt: at, reconciliation: { disposition: "confirmed_not_sent" as const, at },
  } };
  const before = JSON.stringify([modelRun, externalRun]);
  assert.equal(fleetRunMatchesSearch(modelRun, "confirmed dispatched no result"), true);
  assert.equal(fleetRunMatchesSearch(modelRun, "confirmed_dispatched_no_result"), true);
  assert.equal(fleetRunMatchesSearch(modelRun, "2026-12-16"), true);
  assert.equal(fleetRunMatchesSearch(modelRun, new Date(at).toLocaleString()), true);
  assert.equal(fleetRunMatchesSearch(externalRun, "confirmed not sent"), true);
  assert.equal(fleetRunMatchesSearch(externalRun, "2026-12-16T12:03"), true);
  assert.equal(JSON.stringify([modelRun, externalRun]), before);
  const panel = readFileSync(new URL("./fleet-panels.tsx", import.meta.url), "utf8");
  assert.match(panel, /reconciliation outcome, timestamp, and recorded run events/);
});

test("AA112 saved-run search finds superseded reconciliation evidence only on its owning run", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Review operation history"); assert(created.ok);
  const currentRun = { ...created.run, modelOperation: { id: "model:current-attempt", provider: "gemini", state: "claimed" as const } };
  const unrelatedRun = { ...created.run, id: "other-run-without-that-attempt" };
  const events = [
    { id: "history-prior-model-reconcile", runId: currentRun.id, at: "2026-12-16T12:03:00.000Z", kind: "model_outcome_reconciled", detail: "model:previous-attempt · confirmed_dispatched_no_result" },
    { id: "history-other-run", runId: unrelatedRun.id, at: "2026-12-16T12:04:00.000Z", kind: "external_operation_reconciled", detail: "external:private-other-run · confirmed_not_sent" },
  ];
  const before = JSON.stringify([currentRun, unrelatedRun, events]);
  assert.equal(fleetRunMatchesSearch(currentRun, "model:previous-attempt", "", events), true);
  assert.equal(fleetRunMatchesSearch(currentRun, "confirmed dispatched no result", "", events), true);
  assert.equal(fleetRunMatchesSearch(currentRun, "2026-12-16T12:03", "", events), true);
  assert.equal(fleetRunMatchesSearch(currentRun, new Date(events[0]!.at).toLocaleString(), "", events), true);
  assert.equal(fleetRunMatchesSearch(currentRun, "external:private-other-run", "", events), false);
  const selected = selectFleetRunHistory([unrelatedRun, currentRun], "all", "model:previous-attempt", null, () => "", events);
  assert.deepEqual(selected.map(run => run.id), [currentRun.id]);
  assert.deepEqual(selectFleetRunHistory([currentRun], "all", "external:private-other-run", null, () => "", events), []);
  assert.equal(JSON.stringify([currentRun, unrelatedRun, events]), before);
  const panel = readFileSync(new URL("./fleet-panels.tsx", import.meta.url), "utf8");
  assert.match(panel, /run => agentNames\.get\(run\.agentId\) \?\? "Agent", ws\.runEvents/);
  assert.match(panel, /recorded run events without changing the run/);
});

test("AA113 successful model and external reconciliation responses merge one authoritative history event", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Review reconciled run"); assert(created.ok);
  const at = "2026-12-16T12:03:00.000Z";
  const operationStep = created.run.plan[0]!;
  const cases = [
    {
      run: { ...created.run, state: "paused" as const, externalOperation: {
        id: "external:sync", stepId: operationStep.id, state: "reconciled_not_sent" as const, startedAt: at, finishedAt: at,
        reconciliation: { disposition: "confirmed_not_sent" as const, at },
      } },
      event: { id: "external-reconciliation-sync", runId: created.run.id, at, kind: "external_operation_reconciled", detail: "external:sync · confirmed_not_sent" },
    },
    {
      run: { ...created.run, state: "failed" as const, modelOperation: {
        id: "model:sync", provider: "gemini", state: "reconciled_dispatched" as const,
        reconciliation: { disposition: "confirmed_dispatched_no_result" as const, at },
      } },
      event: { id: "model-reconciliation-sync", runId: created.run.id, at, kind: "model_outcome_reconciled", detail: "model:sync · confirmed_dispatched_no_result" },
    },
  ];
  const newerEvents = Array.from({ length: 400 }, (_, index) => ({
    id: `newer-history-event-${index}`, runId: `newer-run-${index}`,
    at: new Date(Date.parse(at) + 60_000 + index).toISOString(), kind: "tool_result", detail: "Later Fleet activity",
  }));
  for (const { run, event } of cases) {
    const initial = { ...created.ws, runs: created.ws.runs.map(item => item.id === run.id ? created.run : item), runEvents: newerEvents };
    const merged = mergeFleetReconciliationResult(initial, run, event);
    assert.deepEqual(merged.runs.find(item => item.id === run.id), run);
    assert.deepEqual(merged.runEvents[0], event);
    assert.equal(merged.runEvents.length, 400);
    const repeated = mergeFleetReconciliationResult(merged, run, event);
    assert.equal(repeated.runEvents.filter(item => item.id === event.id).length, 1);
    const mismatched = mergeFleetReconciliationResult(merged, run, { ...event, runId: "another-run" });
    assert.deepEqual(mismatched.runEvents, merged.runEvents);
  }
  const panel = readFileSync(new URL("./fleet-panels.tsx", import.meta.url), "utf8");
  assert.equal(panel.match(/mergeFleetReconciliationResult\(prev, returned, runEvent\)/g)?.length, 2);
  assert.ok(panel.includes('import { RunCapacityNotice, RunCountsView, RunReconciliationEvidence } from "@/components/mind/run-evidence";'));
});

test("AA109 saved-run search matches task, agent, status and operation evidence without mutating records", () => {
  const added = addAgentFromTemplate(emptyWorkspace(), "Personal assistant"); assert(added.ok);
  const created = enqueueRun(added.ws, added.agent.id, "Review quarterly invoice"); assert(created.ok);
  const stepId = created.run.plan[0]!.id;
  const run = {
    ...created.run, id: "fleet-run-search-42", state: "failed" as const, error: "External operation uncertain",
    externalOperation: { id: "provider-op-77", stepId, state: "unknown" as const, startedAt: "2026-01-01T00:00:00Z" },
  };
  const before = JSON.stringify(run);
  assert.equal(fleetRunMatchesSearch(run, "  QUARTERLY ", "Personal assistant"), true);
  assert.equal(fleetRunMatchesSearch(run, "PERSONAL ASSISTANT", "Personal assistant"), true);
  assert.equal(fleetRunMatchesSearch(run, "fleet-run-search-42"), true);
  assert.equal(fleetRunMatchesSearch(run, "failed"), true);
  assert.equal(fleetRunMatchesSearch(run, "uncertain"), true);
  assert.equal(fleetRunMatchesSearch(run, "provider-op-77"), true);
  assert.equal(fleetRunMatchesSearch(run, "no-such-run"), false);
  assert.equal(fleetRunMatchesSearch(run, "   "), true);
  assert.equal(JSON.stringify(run), before);
  const panel = readFileSync(new URL("./fleet-panels.tsx", import.meta.url), "utf8");
  assert.match(panel, /aria-label="Search saved runs"/);
  assert.match(panel, /selectFleetRunHistory\(ws\.runs, runFilter, runSearch, focusRunId/);
  assert.match(panel, /Clear search/);
  assert.match(panel, /setRunSearch\(""\)/);
  assert.match(panel, /No runs match/);
});
