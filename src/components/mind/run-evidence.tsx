import { countRuns } from "../../lib/mind/core-runtime.ts";
import { fleetRunCapacity, MAX_ACTIVE_FLEET_RUNS, type AgentRun, type RunEvent } from "../../lib/mind/fleet.ts";

export function RunCountsView({ runs, now = new Date().toISOString() }: { runs: AgentRun[]; now?: string }) {
  const counts = countRuns(runs);
  const active = fleetRunCapacity({ runs }, now).active;
  const fields = [[`Active (max ${MAX_ACTIVE_FLEET_RUNS})`, active], ["Queued", counts.queued], ["Waiting for approval", counts.waitingApproval], ["Waiting externally", counts.waitingExternal], ["Cancellation pending", counts.cancellationPending], ["Paused", counts.paused], ["Terminal uncertain", counts.terminalUnresolved], ["Unresolved total", counts.unresolved]] as const;
  return <dl aria-label="Run status counts" className="mt-3 grid grid-cols-2 gap-2 rounded-panel border border-line p-3 text-xs sm:grid-cols-4">{fields.map(([label, count]) => <div key={label}><dt className="text-muted">{label}</dt><dd className="mt-1 font-semibold">{count}</dd></div>)}</dl>;
}

/** Explain workspace backpressure instead of making queued work look stuck or lost. */
export function RunCapacityNotice({ runs, now = new Date().toISOString() }: { runs: AgentRun[]; now?: string }) {
  const capacity = fleetRunCapacity({ runs }, now);
  const queued = runs.filter(run => run.state === "queued").length;
  if (capacity.available || queued === 0) return null;
  return (
    <aside role="status" aria-label="Fleet queue capacity" className="mt-3 rounded-panel border border-line p-3 text-sm">
      <p className="font-semibold">Workspace active-run capacity is {capacity.active} of {capacity.limit}.</p>
      <p className="mt-1">{queued} queued run{queued === 1 ? " remains" : "s remain"} pending and will be eligible when a slot opens.</p>
      <p className="mt-1 text-xs text-muted">Active slots include live worker leases and unresolved model or external outcomes; queued and approval-waiting work do not consume a slot.</p>
    </aside>
  );
}

export function RunEvidence({ run }: { run: AgentRun }) {
  const runtime = run.executionRuntime === "server-local" ? "Server local worker" : run.executionRuntime === "scheduled-local" ? "Local schedule worker" : run.executionRuntime === "browser-local" ? "Browser local worker" : "Runtime not recorded";
  return <dl aria-label="Run execution evidence" className="mt-2 space-y-1 text-xs text-muted">
    <div><dt className="inline">Execution runtime: </dt><dd className="inline">{runtime}. This record does not establish a remote agent or model call.</dd></div>
    <div><dt className="inline">Plan revision: </dt><dd className="inline">{run.definition ? `Agent revision ${run.definition.version}; ${run.definition.maxSteps} step limit; tool order preserved.` : "Legacy run has no immutable plan. Review and create a new run before resuming."}</dd></div>
    <div><dt className="inline">Execution outcome: </dt><dd className="inline">{run.completion?.execution === "budget_exhausted" ? "Step allowance exhausted" : run.completion?.execution === "no_results" ? "No usable result" : run.completion?.execution === "finished" ? "Planned local steps finished" : run.state.replaceAll("_", " ")}</dd></div>
    <div><dt className="inline">Objective verification: </dt><dd className="inline">Unverified. A finished sequence alone does not prove the user's objective was achieved.</dd></div>
    {run.cancellation && <div><dt className="inline">Cancellation: </dt><dd className="inline">Requested {new Date(run.cancellation.requestedAt).toLocaleString()}; {run.cancellation.acknowledgedAt ? `local worker acknowledged ${new Date(run.cancellation.acknowledgedAt).toLocaleString()}` : "acknowledgment pending"}. Completed results remain in this run.</dd></div>}
  </dl>;
}

/** Show owner decisions with machine-readable and human-readable timestamps on the run card. */
export function RunReconciliationEvidence({ run, events = [] }: { run: AgentRun; events?: RunEvent[] }) {
  const external = run.externalOperation?.reconciliation;
  const model = run.modelOperation?.reconciliation;
  const currentOperationIds = new Set([run.externalOperation?.id, run.modelOperation?.id].filter((id): id is string => !!id));
  const historical = events.flatMap(event => {
    if (event.runId !== run.id || !Number.isFinite(Date.parse(event.at))) return [];
    const source = event.kind === "external_operation_reconciled" ? "External"
      : event.kind === "model_outcome_reconciled" ? "Model" : undefined;
    if (!source) return [];
    const disposition = ["confirmed_not_sent", "confirmed_dispatched_no_result"].find(value => event.detail.endsWith(` · ${value}`));
    if (!disposition) return [];
    const operationId = event.detail.slice(0, -(disposition.length + 3));
    if (!operationId.trim() || currentOperationIds.has(operationId)) return [];
    return [{ event, source, operationId, disposition }];
  }).sort((left, right) => Date.parse(right.event.at) - Date.parse(left.event.at)).slice(0, 3);
  return <>
    {external && <p className="mt-1 text-xs text-muted">External operation <code className="break-all">{run.externalOperation!.id}</code> · owner reconciled as {external.disposition.replaceAll("_", " ")} · <time dateTime={external.at}>{new Date(external.at).toLocaleString()}</time>.</p>}
    {model && <p className="mt-1 text-xs text-muted">Model operation <code className="break-all">{run.modelOperation!.id}</code> · owner reconciled as {model.disposition.replaceAll("_", " ")} · <time dateTime={model.at}>{new Date(model.at).toLocaleString()}</time>.</p>}
    {historical.map(({ event, source, operationId, disposition }) => <p key={event.id} className="mt-1 text-xs text-muted">Previous {source.toLowerCase()} operation <code className="break-all">{operationId}</code> · owner reconciled as {disposition.replaceAll("_", " ")} · <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>.</p>)}
  </>;
}
