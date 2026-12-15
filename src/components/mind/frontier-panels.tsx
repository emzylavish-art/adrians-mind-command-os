import type { simulateWorkspaceTwin } from "@/lib/mind/frontier";

export function FrontierKpi({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-panel border border-line bg-bg/60 p-3">
      <p className="text-[10px] uppercase tracking-wider text-muted">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
      <p className="mt-0.5 text-[11px] text-muted">{sub}</p>
    </div>
  );
}

export function FrontierTwinCard({ title, proj }: { title: string; proj: ReturnType<typeof simulateWorkspaceTwin>["baseline"] }) {
  return (
    <div className="rounded-panel border border-line p-4 text-xs">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{title}</h2>
        <span className="tabular-nums text-muted">Risk {proj.riskScore}/100</span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2">
        <div><dt className="text-muted">Simulated runs</dt><dd className="font-medium tabular-nums">{proj.simulatedRuns}</dd></div>
        <div><dt className="text-muted">Estimated steps</dt><dd className="font-medium tabular-nums">{proj.estimatedSteps}</dd></div>
        <div><dt className="text-muted">Queued backpressure</dt><dd className="font-medium tabular-nums">{proj.queuedBackpressure}</dd></div>
        <div><dt className="text-muted">Blocked (missing agent)</dt><dd className="font-medium tabular-nums">{proj.blockedMissingAgent}</dd></div>
        <div className="col-span-2">
          <dt className="text-muted">Token projection ({proj.tokenProjection.confidence})</dt>
          <dd className="font-medium tabular-nums">
            {proj.tokenProjection.projectedTokens === null
              ? `Insufficient actual receipts (${proj.tokenProjection.sampleCount}/3 required)`
              : `${proj.tokenProjection.projectedTokens.toLocaleString()} tokens${proj.tokenProjection.budgetUtilizationPct !== null ? ` (${proj.tokenProjection.budgetUtilizationPct}% of daily budget)` : ""}`}
          </dd>
        </div>
      </dl>
    </div>
  );
}
