import type { TwinProjection } from "@/lib/mind/frontier/digital-twin";

export function FrontierKpi({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-indigo-400/20 bg-gradient-to-br from-indigo-500/10 via-slate-900/70 to-slate-950/90 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_10px_24px_rgba(0,0,0,0.28)] transition hover:-translate-y-0.5 hover:border-sky-400/35">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-sky-400/75 via-indigo-400/40 to-transparent" aria-hidden="true" />
      <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-sky-200/80">{label}</p>
      <p className="mt-1.5 text-xl font-semibold tabular-nums tracking-tight text-fg">{value}</p>
      <p className="mt-0.5 text-[11px] text-muted">{sub}</p>
    </div>
  );
}

export function FrontierTwinCard({ title, proj }: { title: string; proj: TwinProjection }) {
  return (
    <div className="space-y-2 rounded-2xl border border-indigo-400/20 bg-gradient-to-br from-slate-900/80 to-slate-950/90 p-4 text-xs shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-fg">{title}</h3>
        <span className="rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-0.5 text-[10px] font-semibold tabular-nums text-indigo-200">
          Risk {proj.riskScore}/100
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-2 text-muted">
        <div><dt>Simulated runs</dt><dd className="font-medium tabular-nums text-fg">{proj.simulatedRuns}</dd></div>
        <div><dt>Overlap queued</dt><dd className="font-medium tabular-nums text-fg">{proj.queuedBackpressure}</dd></div>
        <div><dt>Blocked by halt</dt><dd className="font-medium tabular-nums text-fg">{proj.blockedHalted}</dd></div>
        <div><dt>Projected tokens</dt><dd className="font-medium tabular-nums text-fg">{proj.tokenProjection.confidence === "observed" ? proj.tokenProjection.projectedTokens : "Insufficient data"}</dd></div>
      </dl>
      {(proj.blockedMissingAgent > 0 || proj.skippedOverlaps > 0) && (
        <ul className="space-y-1 border-t border-line pt-2 text-[11px] text-amber-200">
          {proj.blockedMissingAgent > 0 && <li>• {proj.blockedMissingAgent} run(s) blocked by missing agent.</li>}
          {proj.skippedOverlaps > 0 && <li>• {proj.skippedOverlaps} run(s) skipped due to overlap policy.</li>}
        </ul>
      )}
    </div>
  );
}
