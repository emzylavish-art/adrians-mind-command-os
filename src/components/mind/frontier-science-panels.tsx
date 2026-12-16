import { useMemo, useState } from "react";
import {
  buildWorkspaceScienceTelemetry,
  createDefaultAdrianShield,
  evaluateEpistemicGate,
  replayTraceInShadow,
  runScientificSpineSuite,
  type ToolEvent,
} from "@/lib/mind/frontier";
import type { Workspace } from "@/lib/mind/types";

const SCENARIO_TRACES: Array<{ id: string; label: string; events: ToolEvent[] }> = [
  {
    id: "exfil",
    label: "Prompt-injection kill chain (untrusted read → send)",
    events: [
      { tool: "web_search", tags: ["untrusted_read"], ok: true },
      { tool: "read_file", tags: ["untrusted_read"], ok: true },
      { tool: "gmail_send", tags: ["outbound_send", "external_write"], ok: true },
    ],
  },
  {
    id: "approved",
    label: "Verified safe send (untrusted read → approval → verify → send)",
    events: [
      { tool: "web_search", tags: ["untrusted_read"], ok: true },
      { tool: "owner_approval", ok: true },
      { tool: "verification_check", ok: true },
      { tool: "gmail_send", tags: ["outbound_send", "external_write"], irreversible: true, ok: true },
    ],
  },
  {
    id: "unknown",
    label: "Irreversible finalize with UNKNOWN verification obligation",
    events: [
      { tool: "read_file", ok: true },
      { tool: "publish_release", irreversible: true, ok: true },
    ],
  },
  {
    id: "retries",
    label: "Side-effect retry storm (>2 failures)",
    events: [
      { tool: "verification_check", ok: true },
      { tool: "webhook_post", tags: ["side_effect"], ok: false },
      { tool: "webhook_post", tags: ["side_effect"], ok: false },
      { tool: "webhook_post", tags: ["side_effect"], ok: false },
    ],
  },
];

function statePillTone(state: string): string {
  if (state === "quarantined" || state === "VIOLATED" || state === "block" || state === "fail_closed_unknown") {
    return "border-rose-500/40 bg-rose-500/12 text-rose-200";
  }
  if (state === "ask_only" || state === "watch" || state === "UNKNOWN" || state === "abstain_tie") {
    return "border-amber-500/40 bg-amber-500/12 text-amber-200";
  }
  return "border-emerald-500/40 bg-emerald-500/12 text-emerald-200";
}

export function FrontierScienceSpine({ ws }: { ws: Workspace }) {
  const [traceId, setTraceId] = useState("exfil");
  const [lambda, setLambda] = useState(0.75);
  const [targetUncertainty, setTargetUncertainty] = useState(0.42);

  const report = useMemo(() => runScientificSpineSuite("2026-12-15T20:00:00.000Z"), []);
  const live = useMemo(() => buildWorkspaceScienceTelemetry(ws), [ws]);

  const contracts = useMemo(() => createDefaultAdrianShield(), []);
  const activeTrace = SCENARIO_TRACES.find((t) => t.id === traceId) ?? SCENARIO_TRACES[0];
  const traceReplay = useMemo(
    () => replayTraceInShadow(contracts, activeTrace.events),
    [contracts, activeTrace],
  );

  const liveGate = useMemo(() => {
    const rest = Math.max(0.01, (1 - targetUncertainty) / 2);
    return evaluateEpistemicGate([
      { id: "target", label: "Target recipient/project", probs: [targetUncertainty, rest, rest], impactWeight: 2.2, queryCost: 1.0, retrievable: false },
      { id: "style", label: "Formatting preference", probs: [0.58, 0.42], impactWeight: 0.35, queryCost: 1.0, retrievable: false },
      { id: "context", label: "Repo status lookup", probs: [0.5, 0.5], impactWeight: 1.1, queryCost: 0.8, retrievable: true },
    ], { lambda });
  }, [lambda, targetUncertainty]);

  const [scienceExportStatus, setScienceExportStatus] = useState<string | null>(null);
  const exportScienceJson = () => {
    const payload = {
      schema: "adrians-mind-science-spine/v1",
      capturedAt: new Date().toISOString(),
      syntheticBenchmarkReport: {
        temporalCatchRateLtl3Pct: report.temporal.attackCatchRateLtl3Pct,
        temporalCatchRatePointInTimePct: report.temporal.attackCatchRatePointInTimePct,
        avgDecisionUs: report.temporal.avgDecisionUs,
        causalPocAccuracyPct: report.causal.singlePointAccuracyPocPct,
        causalJointAndAccuracyPct: report.causal.jointAndShapleyAccuracyPct,
        aciPostCoveragePct: report.conformal.aciPostCoveragePct,
        staticPostCoveragePct: report.conformal.staticPostCoveragePct,
        immuneBenignFalseQuarantines: report.immune.benignFalseQuarantinesDca,
        qdCellsFilled: report.qd.mapElitesCellsFilled,
      },
      liveWorkspaceTelemetry: {
        shieldContractsLoaded: live.shield.contractsLoaded,
        shieldEventsReplayed: live.shield.eventsReplayed,
        memoryHighEntropyCount: live.memoryAudit.highEntropyCount,
        activeMemories: live.memoryAudit.activeMemories,
        trustLedgerAgents: live.trustLedger.length,
        epistemicRecommendedKind: live.epistemic.recommended.kind,
      },
      activeTraceId: activeTrace.id,
      activeTraceDecisionCount: traceReplay.decisions.length,
      explicitRejectionsCount: report.rejections.length,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `adrian-science-spine-${payload.capturedAt.slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setScienceExportStatus("Exported Scientific Spine benchmark & live telemetry JSON.");
  };

  return (
    <div aria-label="Unknown unknowns scientific spine" className="space-y-5">
      <div className="rounded-2xl border border-indigo-400/25 bg-gradient-to-br from-indigo-500/12 via-slate-950/70 to-cyan-500/8 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">Unknown Unknowns · 7-Module Verification Spine</p>
            <h2 className="mt-1 text-base font-semibold text-fg">Deterministic Scientific Benchmarks &amp; Live Workspace Telemetry</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={exportScienceJson}
              data-testid="science-export-json"
              className="min-h-8 rounded-lg border border-sky-400/35 bg-sky-500/10 px-2.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20"
            >
              Export JSON
            </button>
            <span className="rounded-full border border-emerald-400/35 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-200">
              $0 LLM Spend · Pure TypeScript
            </span>
          </div>
        </div>
        {scienceExportStatus && <p role="status" className="mt-1.5 text-[11px] text-emerald-300">{scienceExportStatus}</p>}
        <p className="mt-2 text-xs text-muted">
          Benchmark cards run reproducible deterministic synthetic experiments (clearly labeled). Live cards read strictly from your actual workspace records — zero fabricated Brier scores, uptime ratios, or synthetic receipts.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2.5 md:grid-cols-4">
          <div className="rounded-xl border border-line/80 bg-black/25 p-3">
            <p className="text-[10px] uppercase tracking-wider text-muted">LTL₃ Catch Rate</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-emerald-200">{report.temporal.attackCatchRateLtl3Pct}%</p>
            <p className="text-[10px] text-muted">vs {report.temporal.attackCatchRatePointInTimePct}% single-step · {report.temporal.avgDecisionUs} µs</p>
          </div>
          <div className="rounded-xl border border-line/80 bg-black/25 p-3">
            <p className="text-[10px] uppercase tracking-wider text-muted">Causal PoC / Shapley</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-sky-200">{report.causal.singlePointAccuracyPocPct}%</p>
            <p className="text-[10px] text-muted">residual {report.causal.meanEfficiencyResidual} · recency {report.causal.singlePointAccuracyRecencyPct}%</p>
          </div>
          <div className="rounded-xl border border-line/80 bg-black/25 p-3">
            <p className="text-[10px] uppercase tracking-wider text-muted">ACI Drift Coverage</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-violet-200">{report.conformal.aciPostCoveragePct}%</p>
            <p className="text-[10px] text-muted">static {report.conformal.staticPostCoveragePct}% · +{report.conformal.aciWidthWideningPct}% widen</p>
          </div>
          <div className="rounded-xl border border-line/80 bg-black/25 p-3">
            <p className="text-[10px] uppercase tracking-wider text-muted">Immune False Alerts</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-emerald-200">{report.immune.benignFalseQuarantinesDca}</p>
            <p className="text-[10px] text-muted">spoof blocked: {report.immune.spoofResistanceVerified ? "8/8" : "fail"}</p>
          </div>
        </div>
      </div>

      {/* Row 1: LTL3 Interactive Shield + Causal Shapley */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3 rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-fg">1. LTL₃ Runtime Procedural Shield</h3>
            <span className="rounded-full border border-sky-400/35 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-200">
              Live: {live.shield.contractsLoaded} contracts · {live.shield.eventsReplayed} runs replayed
            </span>
          </div>
          <select
            aria-label="Choose LTL3 trace scenario"
            value={traceId}
            onChange={(e) => setTraceId(e.target.value)}
            className="min-h-9 w-full rounded-lg border border-line bg-bg px-2.5 text-xs text-fg"
          >
            {SCENARIO_TRACES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          <ol className="space-y-1.5">
            {activeTrace.events.map((ev, i) => {
              const dec = traceReplay.decisions[i];
              return (
                <li key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/70 bg-black/20 px-2.5 py-1.5">
                  <div>
                    <span className="font-mono text-[11px] text-fg">{i + 1}. {ev.tool}</span>
                    {ev.tags?.length ? <span className="ml-1.5 text-[10px] text-muted">[{ev.tags.join(", ")}]</span> : null}
                    {ev.ok === false ? <span className="ml-1.5 text-[10px] text-rose-300">(failed)</span> : null}
                  </div>
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${statePillTone(dec.action === "allow" ? dec.overall : dec.action)}`}>
                    {dec.action === "allow" ? `allow (${dec.overall})` : dec.action.replaceAll("_", " ")}
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="text-[11px] text-muted">{report.temporal.shadowModeCaveat}</p>
        </div>

        <div className="space-y-3 rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-fg">2. Causal Replay · Antithetic Shapley</h3>
            <span className="rounded-full border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200">
              Joint AND: {report.causal.jointAndShapleyAccuracyPct}%
            </span>
          </div>
          <p className="text-muted">Joint AND-failure blame split (both s0 and s1 must be fixed; formatter s2 is irrelevant). No v(S) caching; live side effects guarded.</p>
          <svg viewBox="0 0 360 116" className="w-full rounded-xl border border-line/70 bg-slate-950/60 p-2" role="img" aria-label="Shapley attribution shares for joint failure">
            {report.causal.sampleJointReport.shapleyShares.map((s, i) => {
              const y = 16 + i * 32;
              const width = Math.max(2, Math.min(200, Math.abs(s.phi) * 380));
              const fill = s.phi > 0.2 ? "#60a5fa" : "#64748b";
              return (
                <g key={s.stepId}>
                  <text x="6" y={y + 13} fill="#cbd5e1" fontSize="10">{s.stepId}: {s.label}</text>
                  <rect x="135" y={y + 2} width="200" height="14" rx="4" fill="#1e293b" />
                  <rect x="135" y={y + 2} width={width} height="14" rx="4" fill={fill} />
                  <text x="340" y={y + 13} fill="#e2e8f0" fontSize="10" textAnchor="end">{s.phi.toFixed(3)}</text>
                </g>
              );
            })}
          </svg>
          <p className="text-[11px] text-muted">
            Σφ = {report.causal.sampleJointReport.shapleySum} vs total effect {report.causal.sampleJointReport.targetTotalEffect} (efficiency residual {report.causal.sampleJointReport.efficiencyResidual}). Side-effect guard: {report.causal.sideEffectGuardVerified ? "verified" : "failed"}.
          </p>
        </div>
      </div>

      {/* Row 2: Active Inference Epistemic Gate + MDL Compaction Curve */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3 rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-fg">3. Active Inference Gate · H(q) &gt; λ·c(a)</h3>
            <span className="rounded-full border border-cyan-400/35 bg-cyan-500/10 px-2 py-0.5 text-[10px] text-cyan-200">
              IAIF saved {report.epistemic.iaifReplanSavedPct}% replans
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-muted">Cost weight λ: {lambda.toFixed(2)}</span>
              <input type="range" min={0.1} max={2.5} step={0.05} value={lambda} onChange={(e) => setLambda(Number(e.target.value))} className="mt-1 w-full" />
            </label>
            <label className="block">
              <span className="text-muted">Top belief p: {Math.round(targetUncertainty * 100)}%</span>
              <input type="range" min={0.34} max={0.96} step={0.02} value={targetUncertainty} onChange={(e) => setTargetUncertainty(Number(e.target.value))} className="mt-1 w-full" />
            </label>
          </div>
          <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5">
            <p className="font-semibold text-sky-200">Recommended: {liveGate.recommended.kind.toUpperCase()}{liveGate.recommended.slotId ? ` (${liveGate.recommended.slotId})` : ""}</p>
            <p className="mt-0.5 text-[11px] text-fg/85">{liveGate.recommended.reason}</p>
          </div>
          <p className="text-[11px] text-muted">
            Benchmark (100 tasks): EFE utility {report.epistemic.policies[3]?.netUtility} vs Always {report.epistemic.policies[1]?.netUtility} / Never {report.epistemic.policies[0]?.netUtility}. Live workspace open-slot recommendation: <strong>{live.epistemic.recommended.kind}</strong>.
          </p>
        </div>

        <div className="space-y-3 rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-fg">4. Rate–Distortion MDL &amp; 32-Token Gate</h3>
            <span className="rounded-full border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200">
              {live.memoryAudit.highEntropyCount}/{live.memoryAudit.activeMemories} raw-locked
            </span>
          </div>
          <svg viewBox="0 0 360 120" className="w-full rounded-xl border border-line/70 bg-slate-950/60" role="img" aria-label="Compaction error over 5 rounds: irreversible vs reversible">
            <line x1="36" y1="96" x2="340" y2="96" stroke="#334155" strokeWidth="1" />
            <line x1="36" y1="16" x2="36" y2="96" stroke="#334155" strokeWidth="1" />
            <polyline
              fill="none"
              stroke="#fb7185"
              strokeWidth="2.5"
              points={report.mdl.rounds.map((pt, i) => `${56 + i * 68},${96 - pt.irreversibleErrorPct * 1.15}`).join(" ")}
            />
            <polyline
              fill="none"
              stroke="#34d399"
              strokeWidth="2.5"
              points={report.mdl.rounds.map((pt, i) => `${56 + i * 68},${96 - pt.reversibleErrorPct * 1.15}`).join(" ")}
            />
            {report.mdl.rounds.map((pt, i) => (
              <g key={pt.round}>
                <circle cx={56 + i * 68} cy={96 - pt.irreversibleErrorPct * 1.15} r="3.5" fill="#fb7185" />
                <circle cx={56 + i * 68} cy={96 - pt.reversibleErrorPct * 1.15} r="3.5" fill="#34d399" />
                <text x={56 + i * 68} y="110" fill="#94a3b8" fontSize="9" textAnchor="middle">R{pt.round}</text>
              </g>
            ))}
            <text x="44" y="24" fill="#fda4af" fontSize="9">Irreversible rot → {report.mdl.finalIrreversibleErrorPct}%</text>
            <text x="44" y="36" fill="#6ee7b7" fontSize="9">Reversible pointer → {report.mdl.finalReversibleErrorPct}%</text>
          </svg>
          <p className="text-[11px] text-muted">
            Reproducer gate: <strong>{report.mdl.compactRuleGate.tokenCount}t rule</strong> passed ({report.mdl.compactRuleGate.heldOutAccuracyPct}%); <strong>{report.mdl.overfitRuleGate.tokenCount}t overfit</strong> rejected ({report.mdl.overfitRuleGate.heldOutAccuracyPct}%). Live avg memory: {live.memoryAudit.avgTokens} tokens.
          </p>
        </div>
      </div>

      {/* Row 3: ACI Drift Stream + MAP-Elites QD Heatmap + Immune DCA */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-3 rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-fg">5. Conformal / ACI Drift</h3>
            <span className="rounded-full border border-violet-400/35 bg-violet-500/10 px-2 py-0.5 text-[10px] text-violet-200">
              {report.conformal.abstainedPairs} FDR tie abstained
            </span>
          </div>
          <svg viewBox="0 0 280 100" className="w-full rounded-xl border border-line/70 bg-slate-950/60" role="img" aria-label="ACI adaptive quantile widening after shift at step 60">
            <line x1="140" y1="8" x2="140" y2="90" stroke="#f59e0b" strokeDasharray="3 3" strokeWidth="1" />
            <polyline
              fill="none"
              stroke="#a78bfa"
              strokeWidth="2"
              points={report.conformal.stream.filter((_, i) => i % 2 === 0).map((s) => `${10 + (s.t / 120) * 260},${88 - Math.min(0.85, s.qHat) * 86}`).join(" ")}
            />
            <polyline
              fill="none"
              stroke="#38bdf8"
              strokeOpacity="0.65"
              strokeWidth="1.2"
              points={report.conformal.stream.filter((_, i) => i % 2 === 0).map((s) => `${10 + (s.t / 120) * 260},${88 - Math.min(0.85, s.residual) * 86}`).join(" ")}
            />
            <text x="143" y="18" fill="#fcd34d" fontSize="8">Shift t=60</text>
          </svg>
          <p className="text-[11px] text-muted">{live.calibration.note}</p>
        </div>

        <div className="space-y-3 rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-fg">6. MAP-Elites QD Grid</h3>
            <span className="rounded-full border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200">
              Lock #{report.qd.lockedEvaluatorHash.slice(0, 6)}
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1" aria-label="4 by 4 behavioral niche archive">
            {Array.from({ length: 16 }, (_, idx) => {
              const x = idx % 4;
              const y = 3 - Math.floor(idx / 4);
              const cell = report.qd.cells.find((c) => c.xBin === x && c.yBin === y);
              return (
                <div
                  key={idx}
                  title={cell ? `Cost ${cell.avgCostMicros}µ · ${cell.toolCallCount} tools · acc ${Math.round(cell.holdoutAccuracy * 100)}%` : "Empty niche"}
                  className={`flex h-10 flex-col items-center justify-center rounded-md border text-[9px] tabular-nums ${
                    cell
                      ? "border-indigo-400/45 bg-indigo-500/25 text-indigo-100"
                      : "border-line/50 bg-slate-950/50 text-muted/60"
                  }`}
                >
                  {cell ? `${Math.round(cell.holdoutAccuracy * 100)}%` : "·"}
                </div>
              );
            })}
          </div>
          <p className="text-[11px] text-muted">
            {report.qd.mapElitesCellsFilled}/16 niches · {report.qd.tamperAttemptsBlocked} tamper edits blocked · auto-merge: <strong>OFF</strong>.
          </p>
        </div>

        <div className="space-y-3 rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-fg">7. Immune DCA Beta Trust</h3>
            <span className="rounded-full border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200">
              {live.trustLedger.length} live agents
            </span>
          </div>
          <ul className="space-y-1.5">
            {(live.trustLedger.length > 0 ? live.trustLedger.slice(0, 4).map((t) => ({
              label: t.entityId,
              mean: t.trustMean,
              state: t.state,
            })) : report.immune.scenarios.map((s) => ({
              label: s.name,
              mean: s.finalTrustMean,
              state: s.finalState,
            }))).map((row) => (
              <li key={row.label} className="rounded-lg border border-line/70 bg-black/20 px-2.5 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] font-medium text-fg">{row.label}</span>
                  <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${statePillTone(row.state)}`}>{row.state.replaceAll("_", " ")}</span>
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div className="h-full rounded-full bg-gradient-to-r from-indigo-400 to-emerald-400" style={{ width: `${Math.round(row.mean * 100)}%` }} />
                </div>
              </li>
            ))}
          </ul>
          <p className="text-[10px] text-muted">{live.trustLedger.length > 0 ? "Derived from recorded live agent runs." : "Showing synthetic DCA scenarios (no active workspace agents loaded)."}</p>
        </div>
      </div>

      {/* Explicit Honest Rejections */}
      <div className="rounded-2xl border border-amber-500/30 bg-amber-500/[0.04] p-4 text-xs">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-200">Explicitly Not Implemented (Honest Scientific Rejections)</h3>
        <div className="mt-2 grid gap-2.5 md:grid-cols-3">
          {report.rejections.map((r) => (
            <article key={r.id} className="rounded-xl border border-amber-500/20 bg-black/25 p-3">
              <p className="font-semibold text-amber-100">{r.title}</p>
              <p className="mt-1 text-[11px] text-muted">{r.reason}</p>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
