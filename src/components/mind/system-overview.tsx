import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, Network, RefreshCw, ShieldCheck } from "lucide-react";
import { getBearerToken } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { ownerConnections, type DashboardConnection } from "@/lib/mind/dashboard/owner-connections";
import type { OperationalHealth } from "@/lib/mind/dashboard/operational-health";
import { buildSystemTopology, type SystemNode, type SystemTopology } from "@/lib/mind/dashboard/system-topology";

type Snapshot = { health: OperationalHealth | null; connections: DashboardConnection[]; unavailable: string[]; checkedAt: string };
type ConnectionReply = { ownerId: string; connections: DashboardConnection[]; unavailable: string[] };
const formatTime = (value: string | null) => value ? new Date(value).toLocaleString() : "Not verified";
const label = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

type GraphNode = SystemNode & { x?: number; y?: number; z?: number };
type GraphApi = {
  backgroundColor: (color: string) => GraphApi;
  showNavInfo: (show: boolean) => GraphApi;
  nodeId: (id: string) => GraphApi;
  nodeLabel: (fn: (node: GraphNode) => string) => GraphApi;
  nodeColor: (fn: (node: GraphNode) => string) => GraphApi;
  nodeVal: (fn: (node: GraphNode) => number) => GraphApi;
  linkColor: (fn: (link: SystemTopology["links"][number]) => string) => GraphApi;
  linkWidth: (width: number) => GraphApi;
  cooldownTicks: (ticks: number) => GraphApi;
  onNodeClick: (fn: (node: GraphNode) => void) => GraphApi;
  graphData: { (): { nodes: GraphNode[] }; (data: SystemTopology): GraphApi };
  cameraPosition: (position: { x: number; y: number; z: number }, target: { x: number; y: number; z: number }, duration: number) => GraphApi;
  width: (width: number) => GraphApi;
  height: (height: number) => GraphApi;
  _destructor: () => void;
};

/** Browser-only WebGL; the list below remains fully operable without graphics. */
function SystemCanvas({ graph, onSelect }: { graph: SystemTopology; onSelect: (id: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<GraphApi | null>(null);
  const latest = useRef(graph);
  const select = useRef(onSelect);
  latest.current = graph; select.current = onSelect;
  const [failure, setFailure] = useState(false);
  const [ready, setReady] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const mount = host.current;
    if (!mount) return;
    let disposed = false;
    let observer: ResizeObserver | null = null;
    let instance: GraphApi | null = null;
    setFailure(false); setReady(false);
    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const dispose = () => {
      observer?.disconnect();
      if (instance) { try { instance._destructor(); } catch { /* already released */ } }
      instance = null; api.current = null;
      mount.replaceChildren();
    };
    const contextLost = (event: Event) => { event.preventDefault(); dispose(); if (!disposed) { setReady(false); setFailure(true); } };
    mount.addEventListener("webglcontextlost", contextLost, true);
    void import("3d-force-graph").then(module => {
      if (disposed) return;
      instance = new module.default(mount, { controlType: "orbit" }) as unknown as GraphApi;
      instance.backgroundColor("#080d14").showNavInfo(false).nodeId("id")
        .nodeLabel(n => label(n.name + " · " + n.status))
        .nodeColor(n => n.color).nodeVal(n => n.kind === "hub" ? 9 : 3)
        .linkColor(l => l.kind === "evidence" ? "#64748b" : "#3b82f6")
        .linkWidth(0.8).cooldownTicks(prefersReducedMotion.matches ? 0 : 100)
        .onNodeClick(n => select.current(n.id))
        .graphData({ nodes: latest.current.nodes.map(n => ({ ...n })), links: latest.current.links.map(l => ({ ...l })) });
      api.current = instance;
      const resize = () => { if (instance) instance.width(Math.max(1, mount.clientWidth)).height(Math.max(1, mount.clientHeight)); };
      resize(); observer = new ResizeObserver(resize); observer.observe(mount);
      setReady(true);
    }).catch(() => { if (!disposed) { dispose(); setFailure(true); } });
    return () => { disposed = true; mount.removeEventListener("webglcontextlost", contextLost, true); dispose(); };
  }, [retry]);
  useEffect(() => {
    const current = api.current;
    if (!current) return;
    const positions = new Map(current.graphData().nodes.map(n => [n.id, n]));
    // Preserve coordinates on polling; the graph library mutates link objects.
    current.graphData({ nodes: graph.nodes.map(n => {
      const before = positions.get(n.id);
      return before ? { ...n, x: before.x, y: before.y, z: before.z } : { ...n };
    }), links: graph.links.map(l => ({ ...l })) });
  }, [graph]);
  return <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#080d14]">
    <div ref={host} className={failure ? "hidden" : "h-[340px] w-full md:h-[460px]"} role="region" aria-label="Interactive account system topology"/>
    {!ready && !failure && <p className="absolute inset-0 grid place-items-center text-sm text-slate-300" role="status">Loading 3D system map…</p>}
    {failure && <div className="p-5 text-sm text-slate-200" role="status">3D graphics are unavailable. The records below still work. <button type="button" className="ml-2 min-h-11 underline" onClick={() => setRetry(n => n + 1)}>Retry 3D</button></div>}
    {ready && <button type="button" className="absolute right-3 top-3 min-h-11 rounded-lg border border-white/20 bg-[#111a27] px-3 text-xs text-white" onClick={() => api.current?.cameraPosition({x: 0, y: 0, z: 220}, {x: 0, y: 0, z: 0}, 0)}>Reset view</button>}
  </div>;
}

function OwnerSystem({ ownerId }: { ownerId: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [revision, setRevision] = useState(0);
  const [selectedId, setSelectedId] = useState("system");
  const [showGraph, setShowGraph] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 900px) and (prefers-reduced-motion: no-preference)");
    setShowGraph(mq.matches);
  }, []);
  useEffect(() => {
    let active = true;
    let inFlight = false;
    let controller: AbortController | null = null;
    let deadline: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      setRefreshing(true);
      const bearer = getBearerToken();
      controller = new AbortController();
      const signal = controller.signal;
      const timed = new Promise<never>((_, reject) => { deadline = setTimeout(() => { controller?.abort(); reject(new Error("Dashboard source timed out")); }, 15_000); });
      const healthRead = async () => {
        const res = await fetch("/api/mind/dashboard/health", { credentials: "include", cache: "no-store", signal, headers: bearer ? { authorization: "Bearer " + bearer } : {} });
        if (!res.ok) throw new Error("Health unavailable");
        const body = await res.json() as { ok: boolean; ownerId?: string; health?: OperationalHealth };
        if (!body.ok || body.ownerId !== ownerId || !body.health || !Array.isArray(body.health.components)) throw new Error("Health identity or response invalid");
        return body.health;
      };
      const connectionRead = async () => {
        const body: ConnectionReply = await ownerConnections();
        if (body.ownerId !== ownerId || !Array.isArray(body.connections) || !Array.isArray(body.unavailable)) throw new Error("Connection identity or response invalid");
        return body;
      };
      try {
        const [health, connections] = await Promise.allSettled([Promise.race([healthRead(), timed]), Promise.race([connectionRead(), timed])]);
        if (!active) return;
        if (bearer !== getBearerToken()) { setSnapshot(null); return; }
        const unavailable = connections.status === "fulfilled" ? [...connections.value.unavailable] : ["Connections"];
        if (health.status === "rejected") unavailable.push("Operational health");
        setSnapshot({ health: health.status === "fulfilled" ? health.value : null, connections: connections.status === "fulfilled" ? connections.value.connections : [], unavailable, checkedAt: new Date().toISOString() });
      } finally {
        if (deadline) clearTimeout(deadline);
        if (active) setRefreshing(false);
        inFlight = false;
      }
    };
    void load();
    const timer = window.setInterval(load, 60_000);
    const onVisibility = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => { active = false; controller?.abort(); if (deadline) clearTimeout(deadline); window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisibility); };
  }, [ownerId, revision]);
  const graph = useMemo(() => buildSystemTopology(snapshot?.health?.components ?? [], snapshot?.connections ?? [], snapshot?.unavailable ?? []), [snapshot]);
  const selected = graph.nodes.find(node => node.id === selectedId) ?? graph.nodes[0];
  const metrics = snapshot?.health?.metrics;
  const readable = snapshot?.health?.components.some(c => c.id === "storage" && c.state === "observed") === true;
  const connectionCount = snapshot && snapshot.unavailable.length === 0 ? snapshot.connections.length : snapshot && !snapshot.unavailable.includes("Connections") ? snapshot.connections.length : null;
  const stats = [
    { label: "Saved connections", value: connectionCount == null ? "—" : String(connectionCount) + (snapshot?.unavailable.some(s => s !== "Operational health") ? "+" : ""), note: "Saved configuration records; + means partial" },
    { label: "Acknowledged operations", value: readable && metrics ? String(metrics.acknowledged) : "—", note: "Retained receipts · 24 hours" },
    { label: "Failed / unknown", value: readable && metrics ? metrics.failed + " / " + metrics.unknown : "—", note: "Retained receipts · 24 hours" },
    { label: "Verified objectives", value: readable && metrics ? String(metrics.verifiedObjectives) : "—", note: "Explicit verification · 24 hours" },
  ];
  return <section className="mx-auto max-w-[1500px] space-y-5 p-4 md:p-6" aria-labelledby="system-overview-heading">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="text-xs font-semibold uppercase tracking-widest text-muted">Account operations</p><h2 id="system-overview-heading" className="mt-1 text-2xl font-semibold">System overview</h2><p className="mt-2 max-w-2xl text-sm text-muted">See saved connections, observed execution and unavailable sources. No provider requests or work are started by this dashboard.</p></div>
      <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-4 text-sm disabled:opacity-50" disabled={refreshing} onClick={() => setRevision(n => n + 1)}><RefreshCw size={15} className={refreshing ? "animate-spin" : ""}/>{refreshing ? "Checking…" : "Refresh"}</button>
    </div>
    <p className="text-xs text-muted" role="status">{refreshing ? (snapshot ? "Refreshing previously received evidence…" : "Checking account sources…") : snapshot ? "Last attempted check: " + formatTime(snapshot.checkedAt) + " · Auto-refresh every minute while visible." : "No snapshot received."}{snapshot?.health?.revision ? " · Revision " + snapshot.health.revision.slice(0, 12) : ""}</p>
    {snapshot && snapshot.unavailable.length > 0 && <div role="status" className="rounded-panel border border-amber-500/30 p-3 text-sm">Some sources are unavailable: {snapshot.unavailable.join(", ")}. Missing data is not zero or healthy.</div>}
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{stats.map(stat => <article key={stat.label} className="rounded-panel border border-line p-4"><p className="text-xs text-muted">{stat.label}</p><p className="mt-2 text-2xl font-semibold tabular-nums">{stat.value}</p><p className="mt-1 text-xs text-muted">{stat.note}</p></article>)}</div>
    <div className="rounded-panel border border-line p-4 md:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3"><div><h3 className="flex items-center gap-2 font-semibold"><Network size={17}/> System topology</h3><p className="mt-1 text-xs text-muted">Blue = saved configuration · green = observed evidence · amber = attention · grey = unverified · red = unavailable.</p></div><button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" aria-expanded={showGraph} onClick={() => setShowGraph(v => !v)}>{showGraph ? "Hide 3D map" : "Show 3D map"}</button></div>
      {showGraph && snapshot && <SystemCanvas graph={graph} onSelect={setSelectedId}/>}
      <p className="my-3 text-xs text-muted">Edges show evidence or saved configuration, not live traffic. Select a record for details.</p>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1" aria-label="System records">{graph.nodes.map(node => <button key={node.id} type="button" aria-pressed={selected.id === node.id} onClick={() => setSelectedId(node.id)} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-panel border border-line p-3 text-left aria-pressed:border-accent"><span className="flex min-w-0 items-center gap-2"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: node.color }}/><span className="min-w-0 break-words text-sm font-medium">{node.name}</span></span><span className="max-w-[45%] text-right text-xs text-muted">{node.status}</span></button>)}</div>
        <article className="min-w-0 rounded-panel border border-line p-4" aria-live="polite"><div className="flex items-center gap-2 text-xs text-muted"><ShieldCheck size={15}/>{selected.kind === "connection" ? "Saved configuration" : "Evidence and scope"}</div><h4 className="mt-2 break-words text-lg font-semibold">{selected.name}</h4><p className="mt-1 text-sm">{selected.status}</p><p className="mt-3 break-words text-sm text-muted">{selected.detail}</p><p className="mt-3 text-xs text-muted">Last verification: {formatTime(selected.lastVerifiedAt)}</p>{selected.href && <a className="mt-2 inline-flex min-h-11 items-center text-sm text-accent underline" href={selected.href}>Manage connection</a>}</article>
      </div>
    </div>
    <div className="flex flex-wrap gap-3"><a className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-4 text-sm" href="/?section=connected"><Network size={15}/> Manage connections</a><a className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-4 text-sm" href="/"><Activity size={15}/> Open AI workspace</a></div>
  </section>;
}
export function SystemOverview() {
  const { user, isPending, error, retry } = useCurrentUserState();
  if (isPending) return <p className="p-6 text-sm text-muted" role="status">Checking account session…</p>;
  if (error) return <div className="p-6 text-sm" role="alert">Account verification failed. <button type="button" className="min-h-11 underline" onClick={retry}>Retry session</button></div>;
  if (!user || user.isDevFallback) return <div className="p-6"><h2 className="text-xl font-semibold">Your system overview</h2><p className="mt-2 text-sm text-muted">Sign in to view private connection and execution evidence. Public fleet activity is available separately.</p><a className="mt-2 inline-flex min-h-11 items-center text-accent underline" href="/login?next=%2Fdashboard">Sign in</a></div>;
  return <OwnerSystem key={JSON.stringify([user.id, user.sessionEpoch])} ownerId={user.id}/>;
}
