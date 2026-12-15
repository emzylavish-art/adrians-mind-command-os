import type { FrontierGraphEdge, FrontierGraphNode, FrontierNodeKind } from "@/lib/mind/frontier/knowledge-graph";

const KIND_COLOR: Record<FrontierNodeKind, string> = {
  project: "#38bdf8",
  task: "#60a5fa",
  chat: "#a78bfa",
  agent: "#34d399",
  run: "#fbbf24",
  schedule: "#fb923c",
  memory: "#2dd4bf",
  file: "#94a3b8",
  recovery: "#f87171",
  audit: "#64748b",
};

export function FrontierGraphSvg({
  nodes,
  edges,
  focusId,
  onSelect,
}: {
  nodes: FrontierGraphNode[];
  edges: FrontierGraphEdge[];
  focusId: string | null;
  onSelect: (id: string) => void;
}) {
  if (!nodes.length) {
    return (
      <div className="flex h-64 items-center justify-center rounded-panel border border-line bg-bg/50 text-sm text-muted">
        No active workspace entities to map yet. Create a project, chat, agent, or note to explore links.
      </div>
    );
  }

  const width = 640;
  const height = 340;
  const cx = width / 2;
  const cy = height / 2;
  const positioned = new Map<string, { x: number; y: number }>();

  const focusNode = nodes.find((n) => n.id === focusId) ?? nodes[0]!;
  positioned.set(focusNode.id, { x: cx, y: cy });
  const ring = nodes.filter((n) => n.id !== focusNode.id).slice(0, 26);
  const rx = 225;
  const ry = 128;
  ring.forEach((node, idx) => {
    const angle = (Math.PI * 2 * idx) / Math.max(1, ring.length) - Math.PI / 2;
    const scale = idx % 2 === 0 ? 1 : 0.72;
    positioned.set(node.id, { x: cx + Math.cos(angle) * rx * scale, y: cy + Math.sin(angle) * ry * scale });
  });

  const visibleEdges = edges.filter((e) => positioned.has(e.from) && positioned.has(e.to));

  return (
    <div className="overflow-hidden rounded-panel border border-line bg-bg/70 p-2">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label="Workspace knowledge graph neighborhood">
        {visibleEdges.map((edge) => {
          const a = positioned.get(edge.from)!;
          const b = positioned.get(edge.to)!;
          const isBridge = edge.kind === "concept_bridge";
          return (
            <line
              key={edge.id}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke={isBridge ? "#38bdf8" : "#334155"}
              strokeWidth={isBridge ? 2 : 1.1}
              strokeDasharray={isBridge ? "4 3" : undefined}
              opacity={isBridge ? 0.85 : 0.65}
            />
          );
        })}
        {[focusNode, ...ring].map((node) => {
          const pos = positioned.get(node.id)!;
          const active = node.id === focusNode.id;
          const radius = active ? 13 : 7;
          const fill = KIND_COLOR[node.kind] ?? "#94a3b8";
          const label = node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label;
          return (
            <g
              key={node.id}
              className="cursor-pointer"
              onClick={() => onSelect(node.id)}
              role="button"
              tabIndex={0}
              aria-label={`${node.kind}: ${node.label}`}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(node.id); } }}
            >
              <circle cx={pos.x} cy={pos.y} r={radius + (active ? 5 : 0)} fill={fill} opacity={active ? 0.16 : 0} />
              <circle cx={pos.x} cy={pos.y} r={radius} fill={fill} stroke={active ? "#f8fafc" : "#080d14"} strokeWidth={active ? 2 : 1.2} />
              <text
                x={pos.x}
                y={pos.y + radius + 12}
                textAnchor="middle"
                fontSize={active ? 10.5 : 9}
                fill={active ? "#e2e8f0" : "#94a3b8"}
              >
                {label}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="mt-2 flex flex-wrap gap-3 border-t border-line px-2 pt-2 text-[11px] text-muted">
        {(Object.keys(KIND_COLOR) as FrontierNodeKind[]).map((kind) => (
          <span key={kind} className="inline-flex items-center gap-1.5 capitalize">
            <span className="inline-block size-2 rounded-full" style={{ backgroundColor: KIND_COLOR[kind] }} />
            {kind}
          </span>
        ))}
      </div>
    </div>
  );
}
