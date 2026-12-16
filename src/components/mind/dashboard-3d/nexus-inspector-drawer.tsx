import { ArrowUpRight, Check, Copy, Pin, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { NexusNode, NexusRecord, NexusState } from "@/lib/mind/dashboard/nexus-data";

const STATE_LABELS: Record<NexusState, string> = {
  observed: "Observed evidence",
  active: "Recorded active",
  attention: "Needs attention",
  unavailable: "Unavailable",
  unknown: "Unverified",
  saved: "Saved record",
};

const STATE_COLORS: Record<NexusState, string> = {
  observed: "#34d399",
  active: "#67e8f9",
  attention: "#fbbf24",
  unavailable: "#fb7185",
  unknown: "#94a3b8",
  saved: "#78a9ff",
};

const fmt = (value: string | null | undefined) =>
  value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : "Not recorded";

type Props = {
  node: NexusNode | (NexusRecord & { kind: "record"; color: string });
  neighbors: NexusRecord[];
  pinned: boolean;
  canPin: boolean;
  onClose: () => void;
  onEnter: (id: string) => void;
  onTogglePin: (id: string) => void;
};

export function NexusInspectorDrawer({
  node,
  neighbors,
  pinned,
  canPin,
  onClose,
  onEnter,
  onTogglePin,
}: Props) {
  const [copied, setCopied] = useState(false);
  const color = STATE_COLORS[node.state];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const copyNodeJson = async () => {
    const payload = {
      id: node.id,
      name: node.name,
      kind: node.kind,
      world: node.world,
      state: node.state,
      recordedAt: node.at ?? null,
      detail: node.detail,
      neighborCount: neighbors.length,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <aside
      className="nexus-inspector-drawer"
      aria-label={`Inspector for ${node.name}`}
      data-testid="nexus-inspector-drawer"
    >
      <div className="nexus-inspector-head">
        <span className="nexus-inspector-orb" style={{ background: node.color, boxShadow: `0 0 18px ${node.color}88` }} />
        <div className="nexus-inspector-title">
          <span className="nexus-inspector-kicker">{node.kind === "world" ? "DOMAIN WORLD" : "RECORD NODE"}</span>
          <h3>{node.name}</h3>
        </div>
        <button
          type="button"
          className="nexus-icon-button"
          aria-label="Close inspector drawer"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>

      <div className="nexus-inspector-badge" style={{ borderColor: `${color}66`, color }}>
        <i style={{ background: color }} />
        {STATE_LABELS[node.state]}
      </div>

      <p className="nexus-muted">{node.detail}</p>

      <dl className="nexus-inspector-meta">
        <div>
          <dt>World</dt>
          <dd>{node.world}</dd>
        </div>
        <div>
          <dt>Recorded</dt>
          <dd>{fmt(node.at)}</dd>
        </div>
      </dl>

      {neighbors.length > 0 && (
        <div className="nexus-inspector-links">
          <span className="nexus-inspector-kicker">Connected records ({neighbors.length})</span>
          <div>
            {neighbors.slice(0, 6).map((item) => (
              <button key={item.id} type="button" onClick={() => onEnter(item.id)}>
                <i style={{ background: STATE_COLORS[item.state] }} />
                <span>{item.name}</span>
                <ArrowUpRight size={11} />
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="nexus-buttons nexus-inspector-actions">
        <button type="button" className="nexus-primary" onClick={() => onEnter(node.id)}>
          Enter {node.kind === "world" ? "world" : "record"}
          <ArrowUpRight size={14} />
        </button>
        <button type="button" onClick={() => void copyNodeJson()} data-testid="inspector-copy-json">
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? "Copied" : "JSON"}
        </button>
        {canPin && (
          <button
            type="button"
            aria-pressed={pinned}
            onClick={() => onTogglePin(node.id)}
          >
            <Pin size={13} />
            {pinned ? "Pinned" : "Pin"}
          </button>
        )}
      </div>
    </aside>
  );
}
