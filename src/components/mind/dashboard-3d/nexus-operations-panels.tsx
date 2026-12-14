import { useMemo, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Activity, AlertTriangle, Cloud, Database, Eye, FolderOpen, Wallet } from "lucide-react";
import { NEXUS_WORLDS, type NexusState } from "@/lib/mind/dashboard/nexus-data";
import type { OperationalHealth } from "@/lib/mind/dashboard/operational-health";

type Coverage = { world: string; loaded: number; known: number; observed: number; active: number; attention: number; saved: number; unknown: number };
type Bin = { total: number; acknowledged: number; failed: number; unknown: number };
const stateColor: Record<NexusState, string> = { observed: "#22d3ee", active: "#10b981", attention: "#f59e0b", unavailable: "#f43f5e", unknown: "#94a3b8", saved: "#22d3ee" };

export function NexusOperationsPanels({ history, generatedAt, coverage, onNavigate }: {
  history: OperationalHealth["history"];
  generatedAt?: string;
  coverage: Coverage[];
  onNavigate: (id: string) => void;
}) {
  const [hours, setHours] = useState<6 | 12 | 24>(24);
  const [hover, setHover] = useState<number | null>(null);
  const bins = useMemo(() => {
    const end = generatedAt && Number.isFinite(Date.parse(generatedAt)) ? Date.parse(generatedAt) : Date.now();
    const windowMs = hours * 60 * 60 * 1000;
    const values: Bin[] = Array.from({ length: 12 }, () => ({ total: 0, acknowledged: 0, failed: 0, unknown: 0 }));
    for (const item of history) {
      const at = Date.parse(item.at);
      const age = end - at;
      if (!Number.isFinite(at) || age < 0 || age > windowMs) continue;
      const index = Math.min(11, Math.floor(((windowMs - age) / windowMs) * 12));
      const bin = values[index];
      bin.total++;
      if (item.state === "succeeded") bin.acknowledged++;
      else if (item.state === "failed") bin.failed++;
      else bin.unknown++;
    }
    return { values, end, total: values.reduce((sum, bin) => sum + bin.total, 0), max: Math.max(1, ...values.map(bin => bin.total)) };
  }, [history, generatedAt, hours]);
  const points = bins.values.map((bin, index) => ({ x: 24 + index * 48, y: 132 - (bin.total / bins.max) * 94, bin }));
  const line = points.map((point, index) => (index ? "L" : "M") + point.x + " " + point.y).join(" ");
  const area = line + " L 552 144 L 24 144 Z";
  const pointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 576;
    setHover(Math.max(0, Math.min(11, Math.round((x - 24) / 48))));
  };
  const attention = coverage.reduce((sum, row) => sum + row.attention, 0);
  return <div className="nexus-operations-row" data-testid="nexus-operations-row">
    <section className="nexus-panel nexus-operations-chart">
      <div className="nexus-panel-head"><h2><Activity size={17}/> Operations · timeline</h2><span className="nexus-small">{bins.total} retained receipts</span></div>
      <div className="nexus-chart-controls" role="group" aria-label="Operations time window">{([24, 12, 6] as const).map(value => <button key={value} type="button" aria-pressed={hours === value} onClick={() => { setHours(value); setHover(null); }}>{value}h</button>)}</div>
      {bins.total ? <svg className="nexus-operations-svg" viewBox="0 0 576 164" role="img" aria-label={bins.total + " retained operations across the last " + hours + " hours"} onPointerMove={pointerMove} onPointerLeave={() => setHover(null)}>
        <defs><linearGradient id="nexus-ops-gradient" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#22d3ee" stopOpacity=".34"/><stop offset="100%" stopColor="#8b5cf6" stopOpacity=".015"/></linearGradient></defs>
        {[38, 72, 106, 144].map(y => <line key={y} x1="24" x2="552" y1={y} y2={y} stroke="#ffffff" strokeOpacity=".08" strokeDasharray="3 5"/>)}
        <path d={area} fill="url(#nexus-ops-gradient)"/><path d={line} fill="none" stroke="#67e8f9" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round"/>
        {points.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r={hover === index ? 5 : 3} fill="#cffafe" stroke="#0891b2" strokeWidth="1.5"/>)}
        {hover !== null && <><line x1={points[hover].x} x2={points[hover].x} y1="18" y2="144" stroke="#e0f2fe" strokeDasharray="3 4"/><rect x={Math.min(490, Math.max(24, points[hover].x - 30))} y="4" width="62" height="23" rx="6" fill="#172033" stroke="#475569"/><text x={Math.min(521, Math.max(55, points[hover].x + 1))} y="19" textAnchor="middle" fill="#f8fafc" fontSize="11">{points[hover].bin.total} events</text></>}
        <text x="24" y="159" fill="#8fa0bd" fontSize="11">{hours}h ago</text><text x="552" y="159" textAnchor="end" fill="#8fa0bd" fontSize="11">Now</text>
      </svg> : <div className="nexus-no-chart">No timestamped operations in this window. No activity is inferred.</div>}
      <div className="nexus-chart-legend"><span><i style={{ background: "#10b981" }}/>Acknowledged {bins.values.reduce((sum, bin) => sum + bin.acknowledged, 0)}</span><span><i style={{ background: "#f43f5e" }}/>Failed {bins.values.reduce((sum, bin) => sum + bin.failed, 0)}</span><span><i style={{ background: "#94a3b8" }}/>Other / unknown {bins.values.reduce((sum, bin) => sum + bin.unknown, 0)}</span></div>
    </section>
    <section className="nexus-panel nexus-operations-visibility">
      <div className="nexus-panel-head"><h2><Eye size={17}/> Operational visibility</h2><span className="nexus-small">Loaded evidence</span></div>
      <div className="nexus-visibility-list">{coverage.map(row => { const world = NEXUS_WORLDS.find(item => item.id === row.world); const segments: [number, string][] = [[row.observed, stateColor.observed], [row.active, stateColor.active], [row.attention, stateColor.attention], [row.saved, stateColor.saved], [row.unknown, stateColor.unknown]]; return <button type="button" key={row.world} onClick={() => onNavigate(row.world)}><span>{world?.name ?? row.world}</span><span className="nexus-visibility-track">{segments.filter(([count]) => count > 0).map(([count, color]) => <i key={color} style={{ width: (count / Math.max(1, row.known)) * 100 + "%", background: color }}/>)}</span><small>{row.loaded}/{row.known || "—"}</small></button>; })}</div>
      <p className="nexus-micro">{attention} loaded records need review. Counts are coverage, not uptime.</p>
    </section>
  </div>;
}

export function NexusBottomTelemetry({ attention, totalRecords, knowledge, usage, checkedAt, freshness, onNavigate, onReviewAttention, onRefreshKnowledge }: {
  attention: number; totalRecords: number; knowledge: string; usage: string; checkedAt: string;
  freshness: { snapshot: string; knowledge: string; updates: string };
  onNavigate: (id: string) => void; onReviewAttention: () => void; onRefreshKnowledge: () => void;
}) {
  const [freshnessOpen, setFreshnessOpen] = useState(false);
  const attentionShare = totalRecords ? Math.min(1, attention / totalRecords) : 0;
  return <section className="nexus-bottom-telemetry" aria-label="Bottom telemetry">
    <div className="nexus-weather-tile">
      <button type="button" onClick={() => onNavigate("nexus")}><Cloud size={16}/><span>System weather</span><strong>{attention}/{totalRecords}</strong><small>Attention / loaded evidence</small></button>
      <svg viewBox="0 0 44 44" role="img" aria-label={totalRecords ? Math.round(attentionShare * 100) + "% of loaded records need review" : "No evidence loaded"}>
        <circle cx="22" cy="22" r="17" fill="none" stroke="#263246" strokeWidth="4"/>
        <circle cx="22" cy="22" r="17" fill="none" stroke="#f59e0b" strokeWidth="4" strokeLinecap="round" strokeDasharray="106.8" strokeDashoffset={106.8 * (1 - attentionShare)} transform="rotate(-90 22 22)"/>
      </svg>
    </div>
    <div className="nexus-knowledge-tile"><button type="button" onClick={() => onNavigate("knowledge")}><FolderOpen size={16}/><span>Knowledge</span><strong>{knowledge}</strong><small>Granted pages loaded</small></button><button type="button" className="nexus-knowledge-refresh" onClick={onRefreshKnowledge}>Re-sync</button></div>
    <button type="button" onClick={() => onNavigate("finance")}><Wallet size={16}/><span>Usage & spend</span><strong>Recorded</strong><small>{usage}</small></button>
    <button type="button" data-testid="nexus-attention-review" aria-label="Review attention records" onClick={onReviewAttention}><AlertTriangle size={16}/><span>Attention</span><strong>{attention}</strong><small>Review loaded records</small></button>
    <div className="nexus-freshness-wrap">
      <button type="button" data-testid="nexus-freshness-trigger" aria-expanded={freshnessOpen} aria-controls={freshnessOpen ? "nexus-freshness-drawer" : undefined} onClick={() => setFreshnessOpen(open => !open)}><Database size={16}/><span>Data freshness</span><strong>{checkedAt}</strong><small>Last source check · details</small></button>
      {freshnessOpen&&<div id="nexus-freshness-drawer" className="nexus-freshness-drawer" role="region" aria-label="Data freshness details">
        <div><span>Account snapshot</span><strong>{freshness.snapshot}</strong><small>Owner-scoped health and inventory</small></div>
        <div><span>Knowledge graph</span><strong>{freshness.knowledge}</strong><small>Granted Notion workspace data</small></div>
        <div><span>Live updates</span><strong>{freshness.updates}</strong><small>Change stream and polling state</small></div>
      </div>}
    </div>
  </section>;
}
