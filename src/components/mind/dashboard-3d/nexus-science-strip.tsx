import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ChevronDown, ShieldCheck, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import type { NexusRecord } from "@/lib/mind/dashboard/nexus-data";
import {
  createBetaTrustRecord,
  runScientificSpineSuite,
  updateBetaTrust,
} from "@/lib/mind/frontier";

export function NexusScienceStrip({ records }: { records: readonly NexusRecord[] }) {
  const [open, setOpen] = useState(false);

  const spine = useMemo(() => runScientificSpineSuite("2026-12-15T20:00:00.000Z"), []);

  // Derive live immune Beta trust posture honestly from loaded Nexus records.
  const worldTrust = useMemo(() => {
    const groups = new Map<string, NexusRecord[]>();
    for (const r of records) {
      const list = groups.get(r.world) ?? [];
      list.push(r);
      groups.set(r.world, list);
    }
    return [...groups.entries()]
      .slice(0, 6)
      .map(([world, rows]) => {
        let rec = createBetaTrustRecord(world, 4, 1);
        for (const r of rows.slice(0, 20)) {
          const isBad = r.state === "unavailable";
          const isWarn = r.state === "attention";
          const isGood = r.state === "observed" || r.state === "active";
          rec = updateBetaTrust(rec, {
            entityId: world,
            pamp: isBad ? 0.55 : 0,
            damp: isWarn ? 0.45 : isBad ? 0.6 : 0.08,
            safe: isGood ? 0.85 : isWarn || isBad ? 0 : 0.35,
            safeOrigin: "server_receipt",
          });
        }
        return rec;
      })
      .sort((a, b) => a.trustMean - b.trustMean);
  }, [records]);

  const quarantinedCount = worldTrust.filter((w) => w.state === "quarantined" || w.state === "ask_only").length;

  const chips = [
    { id: "ltl", label: "LTL₃ Shield", value: `${spine.temporal.attackCatchRateLtl3Pct}% catch`, tone: "emerald" },
    { id: "car", label: "Causal PoC", value: `${spine.causal.singlePointAccuracyPocPct}%`, tone: "sky" },
    { id: "efe", label: "Active Inf.", value: `-${spine.epistemic.iaifReplanSavedPct}% replans`, tone: "cyan" },
    { id: "mdl", label: "MDL Gate", value: `${spine.mdl.compactRuleGate.tokenCount}t pass`, tone: "indigo" },
    { id: "aci", label: "ACI Drift", value: `${spine.conformal.aciPostCoveragePct}% cov`, tone: "violet" },
    { id: "qd", label: "MAP-Elites", value: `${spine.qd.tamperAttemptsBlocked} tampers blocked`, tone: "blue" },
    {
      id: "dca",
      label: "Immune DCA",
      value: quarantinedCount > 0 ? `${quarantinedCount} review` : `${worldTrust.length} worlds ok`,
      tone: quarantinedCount > 0 ? "amber" : "emerald",
    },
  ];

  return (
    <section className="nexus-panel nexus-science-strip" aria-label="Unknown unknowns scientific spine telemetry">
      <div className="nexus-science-head">
        <div className="nexus-science-title">
          <span className="nexus-science-badge"><ShieldCheck size={14} /></span>
          <div>
            <h2>Scientific Spine · 7 Unknown-Unknowns Engines</h2>
            <p className="nexus-micro">
              Deterministic local verification · synthetic benchmark badges + live DCA trust over {records.length} loaded records
            </p>
          </div>
        </div>
        <div className="nexus-science-actions">
          <button
            type="button"
            className="nexus-science-toggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <Sparkles size={13} /> {open ? "Compact" : "Inspect"} <ChevronDown size={13} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 160ms ease" }} />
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
            className="nexus-action nexus-science-link"
          >
            Open Observatory <ArrowUpRight size={13} />
          </Link>
        </div>
      </div>

      <div className="nexus-science-chips">
        {chips.map((c) => (
          <div key={c.id} className="nexus-sci-chip" data-tone={c.tone}>
            <span>{c.label}</span>
            <strong>{c.value}</strong>
          </div>
        ))}
      </div>

      {open && (
        <div className="nexus-science-detail">
          <div className="nexus-science-trust">
            <span className="nexus-small">Live world Beta-trust posterior (from loaded Nexus states)</span>
            {worldTrust.length === 0 ? (
              <p className="nexus-muted">No loaded records yet to compute trust posteriors.</p>
            ) : (
              <div className="nexus-trust-grid">
                {worldTrust.map((t) => (
                  <div key={t.entityId} className="nexus-trust-row">
                    <div>
                      <strong>{t.entityId}</strong>
                      <small data-state={t.state}>{t.state.replaceAll("_", " ")} · {(t.trustMean * 100).toFixed(0)}%</small>
                    </div>
                    <div className="nexus-trust-bar">
                      <i data-state={t.state} style={{ width: `${Math.round(t.trustMean * 100)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <p className="nexus-micro">
            Provenance: LTL₃ ({spine.temporal.avgDecisionUs} µs/decision), Causal Shapley (residual {spine.causal.meanEfficiencyResidual}), EFE ({spine.epistemic.policies[3]?.netUtility} net util), MDL (rot {spine.mdl.finalIrreversibleErrorPct}% vs {spine.mdl.finalReversibleErrorPct}% rev), ACI (+{spine.conformal.aciWidthWideningPct}% widen on shift), and MAP-Elites (auto-merge OFF) run reproducible local benchmarks. Live router calibration awaits production migration <code>0042</code>.
          </p>
        </div>
      )}
    </section>
  );
}
