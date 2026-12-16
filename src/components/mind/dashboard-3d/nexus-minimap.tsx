import { NEXUS_WORLDS, type NexusNode, type NexusState } from "@/lib/mind/dashboard/nexus-data";

const STATE_COLORS: Record<NexusState, string> = {
  observed: "#34d399",
  active: "#67e8f9",
  attention: "#fbbf24",
  unavailable: "#fb7185",
  unknown: "#94a3b8",
  saved: "#78a9ff",
};

type Props = {
  nodes: readonly NexusNode[];
  currentWorld: string;
  onSelect: (id: string) => void;
};

/**
 * Interactive 2D polar radar minimap showing real loaded world nodes and evidence states.
 * Click any blip to fly straight into that world.
 */
export function NexusMinimap({ nodes, currentWorld, onSelect }: Props) {
  const worlds = nodes.filter((n) => n.kind === "world");
  if (worlds.length === 0) return null;

  const size = 98;
  const center = size / 2;
  const ringR = 36;

  return (
    <div className="nexus-minimap" role="region" aria-label="Polar radar minimap" data-testid="nexus-minimap">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={center} cy={center} r={44} fill="rgba(4,8,20,0.72)" stroke="rgba(125,211,252,0.28)" strokeWidth="1" />
        <circle cx={center} cy={center} r={28} fill="none" stroke="rgba(148,163,255,0.16)" strokeWidth="0.8" strokeDasharray="2 3" />
        <circle cx={center} cy={center} r={14} fill="none" stroke="rgba(148,163,255,0.14)" strokeWidth="0.8" />
        <line x1={center} y1={5} x2={center} y2={size - 5} stroke="rgba(125,211,252,0.14)" strokeWidth="0.7" />
        <line x1={5} y1={center} x2={size - 5} y2={center} stroke="rgba(125,211,252,0.14)" strokeWidth="0.7" />
        <g
          className="nexus-minimap-blip"
          role="button"
          tabIndex={0}
          aria-label="Return to Nexus overview"
          onClick={() => onSelect("nexus")}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelect("nexus");
            }
          }}
        >
          <title>Nexus overview</title>
          <circle cx={center} cy={center} r={6} fill="transparent" />
          <circle cx={center} cy={center} r={4.5} fill={currentWorld === "nexus" ? "#c4b5fd" : "#67e8f9"} />
        </g>
        {worlds.map((node, idx) => {
          const angle = (idx / Math.max(1, worlds.length)) * Math.PI * 2 - Math.PI / 2;
          const x = center + Math.cos(angle) * ringR;
          const y = center + Math.sin(angle) * ringR;
          const color = STATE_COLORS[node.state];
          const isCurrent = node.id === currentWorld;
          const worldMeta = NEXUS_WORLDS.find((w) => w.id === node.id);
          return (
            <g
              key={node.id}
              className="nexus-minimap-blip"
              data-current={isCurrent ? "true" : "false"}
              role="button"
              tabIndex={0}
              aria-label={`Jump to ${worldMeta?.name ?? node.name}`}
              onClick={() => onSelect(node.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(node.id);
                }
              }}
            >
              <title>{`${node.name} · ${node.state}`}</title>
              {(isCurrent || node.state === "attention" || node.state === "unavailable") && (
                <circle cx={x} cy={y} r={isCurrent ? 6.5 : 5.5} fill="none" stroke={color} strokeWidth="1" opacity="0.65" />
              )}
              <circle cx={x} cy={y} r={isCurrent ? 3.8 : 2.9} fill={color} />
            </g>
          );
        })}
      </svg>
      <span className="nexus-minimap-label">RADAR · {worlds.length}</span>
    </div>
  );
}
