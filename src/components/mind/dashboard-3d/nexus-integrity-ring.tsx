import type { NexusState } from "@/lib/mind/dashboard/nexus-data";

const SEGMENTS: Array<{ key: NexusState; label: string; color: string }> = [
  { key: "observed", label: "Observed", color: "#34d399" },
  { key: "active", label: "Active", color: "#67e8f9" },
  { key: "saved", label: "Saved", color: "#78a9ff" },
  { key: "attention", label: "Attention", color: "#fbbf24" },
  { key: "unavailable", label: "Unavailable", color: "#fb7185" },
  { key: "unknown", label: "Unverified", color: "#64748b" },
];

export function NexusIntegrityRing({ evidence }: { evidence: Record<NexusState, number> }) {
  const total = SEGMENTS.reduce((sum, s) => sum + (evidence[s.key] ?? 0), 0);
  const r = 19;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div
      className="nexus-ring-widget"
      role="img"
      aria-label={total > 0 ? `Loaded evidence distribution across ${total} records` : "No loaded evidence records"}
      title={total > 0 ? `${total} loaded records · observed ${evidence.observed}, active ${evidence.active}, attention ${evidence.attention}, unavailable ${evidence.unavailable}` : "No records loaded"}
    >
      <svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true">
        <circle cx="24" cy="24" r={r} fill="none" stroke="rgba(148,163,255,0.14)" strokeWidth="4" />
        {total > 0 &&
          SEGMENTS.map((seg) => {
            const count = evidence[seg.key] ?? 0;
            if (count <= 0) return null;
            const len = (count / total) * circ;
            const el = (
              <circle
                key={seg.key}
                cx="24"
                cy="24"
                r={r}
                fill="none"
                stroke={seg.color}
                strokeWidth="4"
                strokeDasharray={`${Math.max(1.5, len - 1.2)} ${circ}`}
                strokeDashoffset={-offset}
                strokeLinecap="round"
                transform="rotate(-90 24 24)"
              />
            );
            offset += len;
            return el;
          })}
        <text x="24" y="23" textAnchor="middle" fill="#f8fafc" fontSize="10.5" fontWeight="700" style={{ fontVariantNumeric: "tabular-nums" }}>
          {total}
        </text>
        <text x="24" y="31.5" textAnchor="middle" fill="#94a3b8" fontSize="5.2" letterSpacing="0.06em">
          RECS
        </text>
      </svg>
      <div className="nexus-ring-copy">
        <span className="nexus-ring-label">Evidence mix</span>
        <span className="nexus-ring-sub">
          <i style={{ background: "#34d399" }} /> {evidence.observed}
          <i style={{ background: "#67e8f9", marginLeft: 5 }} /> {evidence.active}
          <i style={{ background: "#fbbf24", marginLeft: 5 }} /> {evidence.attention + evidence.unavailable}
        </span>
      </div>
    </div>
  );
}
