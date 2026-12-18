import { Contrast, Download, GitCompareArrows, Layers3, Microscope, Search } from "lucide-react";
import { useEffect, useState } from "react";
import type { NexusState } from "@/lib/mind/dashboard/nexus-data";
import { openOsCommandPalette } from "../os-shell-events";

type EvidenceCounts = Record<NexusState, number>;

type Props = {
  ownerId: string | null;
  evidence: EvidenceCounts;
  attentionCount: number;
  watchMode: "connected" | "connecting" | "polling" | "standby";
  highContrast: boolean;
  denseHud: boolean;
  onToggleContrast: () => void;
  onToggleDense: () => void;
  onOpenCausalDiag: () => void;
  onExportBrief?: () => void;
};

const STATE_ORDER: Array<{ key: NexusState; label: string; color: string }> = [
  { key: "observed", label: "Observed", color: "#34d399" },
  { key: "active", label: "Active", color: "#67e8f9" },
  { key: "saved", label: "Saved", color: "#78a9ff" },
  { key: "attention", label: "Attention", color: "#fbbf24" },
  { key: "unavailable", label: "Unavail", color: "#fb7185" },
  { key: "unknown", label: "Unverified", color: "#94a3b8" },
];

export function NexusPulseRibbon({
  ownerId,
  evidence,
  attentionCount,
  watchMode,
  highContrast,
  denseHud,
  onToggleContrast,
  onToggleDense,
  onOpenCausalDiag,
  onExportBrief,
}: Props) {
  const [delta, setDelta] = useState<{ total: number; attention: number; observed: number } | null>(null);
  const [showDiff, setShowDiff] = useState(true);

  const total = STATE_ORDER.reduce((sum, s) => sum + (evidence[s.key] ?? 0), 0);

  useEffect(() => {
    if (total === 0) return;
    const storageKey = `adrian:nexus-prev-counts:${ownerId ?? "public"}`;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const prev = JSON.parse(raw) as { total?: number; attention?: number; observed?: number };
        if (typeof prev.total === "number" && typeof prev.attention === "number" && typeof prev.observed === "number") {
          setDelta({
            total: total - prev.total,
            attention: attentionCount - prev.attention,
            observed: evidence.observed - prev.observed,
          });
        }
      }
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({ total, attention: attentionCount, observed: evidence.observed }),
      );
    } catch {
      // sessionStorage unavailable
    }
  }, [ownerId, total, attentionCount, evidence.observed]);

  const hasDelta = delta && (delta.total !== 0 || delta.attention !== 0 || delta.observed !== 0);

  return (
    <section
      className="nexus-pulse-ribbon"
      aria-label="Live telemetry ribbon and quick controls"
      data-testid="nexus-pulse-ribbon"
    >
      <div className="nexus-pulse-left">
        <span className="nexus-pulse-chip" data-live={watchMode === "connected" ? "true" : "false"}>
          <i className="nexus-pulse-dot" />
          {watchMode === "connected" ? "STREAM LIVE" : watchMode === "connecting" ? "SYNCING" : watchMode === "standby" ? "STANDBY" : "POLL 20S"}
        </span>
        <div
          className="nexus-pulse-meter"
          role="img"
          aria-label={`Loaded evidence composition: ${STATE_ORDER.map(({ key, label }) => `${label} ${evidence[key] ?? 0}`).join(", ")}`}
        >
          {STATE_ORDER.map(({ key, label, color }) => {
            const count = evidence[key] ?? 0;
            if (count <= 0) return null;
            return (
              <span
                key={key}
                title={`${label}: ${count}`}
                style={{ width: `${(count / Math.max(1, total)) * 100}%`, background: color }}
              />
            );
          })}
        </div>
        <span className="nexus-pulse-total">
          <strong>{total}</strong> loaded
          {showDiff && hasDelta && (
            <em className="nexus-pulse-delta" data-warn={delta.attention > 0 ? "true" : "false"}>
              {delta.total >= 0 ? `+${delta.total}` : delta.total} total ·{" "}
              {delta.observed >= 0 ? `+${delta.observed}` : delta.observed} obs
              {delta.attention !== 0
                ? ` · ${delta.attention > 0 ? `+${delta.attention}` : delta.attention} attn`
                : ""}
            </em>
          )}
        </span>
      </div>

      <div className="nexus-pulse-actions">
        <button
          type="button"
          className="nexus-pulse-btn"
          aria-pressed={showDiff}
          onClick={() => setShowDiff((v) => !v)}
          title="Compare loaded counts against your previous snapshot in this browser tab"
        >
          <GitCompareArrows size={13} aria-hidden="true" />
          <span>Diff</span>
        </button>
        <button
          type="button"
          className="nexus-pulse-btn"
          onClick={onOpenCausalDiag}
          title="Open sandboxed Causal Replay & Shapley failure attribution workbench"
          data-testid="nexus-open-causal-diag"
        >
          <Microscope size={13} aria-hidden="true" />
          <span>Diagnose</span>
        </button>
        {onExportBrief && (
          <button
            type="button"
            className="nexus-pulse-btn"
            onClick={onExportBrief}
            title="Download vector brief snapshot of current evidence counts (SVG)"
            data-testid="nexus-export-brief"
          >
            <Download size={13} aria-hidden="true" />
            <span>Export</span>
          </button>
        )}
        <button
          type="button"
          className="nexus-pulse-btn"
          aria-pressed={highContrast}
          onClick={onToggleContrast}
          title="Toggle high-contrast daylight mode"
        >
          <Contrast size={13} aria-hidden="true" />
          <span>Contrast</span>
        </button>
        <button
          type="button"
          className="nexus-pulse-btn"
          aria-pressed={denseHud}
          onClick={onToggleDense}
          title="Toggle compact HUD density for smaller displays"
        >
          <Layers3 size={13} aria-hidden="true" />
          <span>Dense</span>
        </button>
        <button
          type="button"
          className="nexus-pulse-btn nexus-pulse-cmdk"
          onClick={openOsCommandPalette}
          title="Open global command palette (Cmd/Ctrl+K)"
        >
          <Search size={13} aria-hidden="true" />
          <span>⌘K</span>
        </button>
      </div>
    </section>
  );
}
