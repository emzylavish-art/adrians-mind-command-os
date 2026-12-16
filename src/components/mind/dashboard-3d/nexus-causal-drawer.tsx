import { Link } from "@tanstack/react-router";
import { Download, Microscope, ShieldCheck, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { buildCausalBenchmarkTraces } from "@/lib/mind/frontier/causal-replay";
import { diagnoseRunWithCausalReplay } from "@/lib/mind/frontier/live-runtime";

type Props = {
  onClose: () => void;
};

/**
 * Sandboxed Causal Replay & Antithetic Shapley post-mortem drawer.
 * Explicitly labeled synthetic benchmark traces until live failed-run traces
 * are recorded with sandboxed deterministic mocks (never replays real side effects).
 */
export function NexusCausalDrawer({ onClose }: Props) {
  const traces = useMemo(() => buildCausalBenchmarkTraces(), []);
  const [selectedIdx, setSelectedIdx] = useState(0);

  const activeTrace = traces[selectedIdx] ?? traces[0];
  const diagnosis = useMemo(() => diagnoseRunWithCausalReplay(activeTrace), [activeTrace]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const exportJson = () => {
    const payload = {
      schema: "adrians-mind-causal-replay/v1",
      syntheticBenchmark: true,
      exportedAt: new Date().toISOString(),
      traceId: activeTrace?.id ?? null,
      traceKind: activeTrace?.kind ?? null,
      report: diagnosis.report ?? null,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `adrian-causal-${activeTrace?.id ?? "trace"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      className="nexus-panel nexus-causal-drawer"
      aria-label="Sandboxed Causal Replay diagnostics"
      data-testid="nexus-causal-drawer"
    >
      <div className="nexus-panel-head">
        <h2>
          <Microscope size={16} />
          Causal Replay Post-Mortem · SCM do(·) &amp; Antithetic Shapley
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="nexus-pulse-btn"
            onClick={exportJson}
            data-testid="causal-export-json"
            title="Export sandboxed causal attribution report as JSON"
          >
            <Download size={12} aria-hidden="true" />
            <span>JSON</span>
          </button>
          <Link
            to="/frontier"
            onClick={() => {
              try {
                sessionStorage.setItem("adrian:frontier-jump-tab", "science");
              } catch {
                // storage unavailable
              }
            }}
            className="nexus-pulse-btn"
          >
            Science Spine
          </Link>
          <button type="button" className="nexus-icon-button" aria-label="Close Causal Replay panel" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </div>
      <p className="nexus-muted">
        <ShieldCheck size={12} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} />
        <strong>Sandboxed synthetic benchmark</strong> (real external side-effecting steps are strictly refused by{" "}
        <code>canSafelyReplayStep()</code>). Select a planted failure trace to inspect its Point of Commitment and blame split.
      </p>

      <div className="nexus-causal-controls">
        <label className="nexus-small">
          Planted trace
          <select
            aria-label="Select planted causal trace"
            value={selectedIdx}
            onChange={(e) => setSelectedIdx(Number(e.target.value))}
          >
            {traces.map((t, idx) => (
              <option key={t.id} value={idx}>
                {t.id} · {t.kind === "joint_and_failure" ? "Joint AND failure" : "Single-point PoC"}
              </option>
            ))}
          </select>
        </label>
        {diagnosis.report && (
          <div className="nexus-causal-kpis">
            <span>
              Baseline pass <strong>{(diagnosis.report.baselineSuccess * 100).toFixed(0)}%</strong>
            </span>
            <span>
              Full fix pass <strong>{(diagnosis.report.fullInterventionSuccess * 100).toFixed(0)}%</strong>
            </span>
            <span>
              PoC step <strong>{diagnosis.report.pointOfCommitmentStepId ?? "Joint"}</strong>
            </span>
            <span>
              Efficiency residual <strong>{diagnosis.report.efficiencyResidual.toFixed(3)}</strong>
            </span>
          </div>
        )}
      </div>

      {diagnosis.report && (
        <div className="nexus-causal-bars">
          {diagnosis.report.shapleyShares.map((share, idx) => {
            const stepResult = diagnosis.report?.stepResults[idx];
            const isPoc = diagnosis.report?.pointOfCommitmentStepId === share.stepId;
            const pct = Math.max(2, Math.min(100, Math.abs(share.phi) * 100));
            return (
              <div key={share.stepId} className="nexus-causal-row" data-poc={isPoc ? "true" : "false"}>
                <div className="nexus-causal-row-head">
                  <strong>
                    s{idx} · {share.label}
                  </strong>
                  <span>
                    {isPoc ? "Point of Commitment · " : ""}
                    φ = {share.phi.toFixed(3)} · Δ = {((stepResult?.deltaFromBaseline ?? 0) * 100).toFixed(1)}%
                  </span>
                </div>
                <div className="nexus-causal-track">
                  <i style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
