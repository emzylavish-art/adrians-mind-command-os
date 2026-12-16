import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import {
  analyzeWorkspaceFrontier,
  applySignalFeedback,
  buildActivityTimeline,
  emptySignalFeedback,
  evaluateDecisionCouncil,
  forecastProjectMilestones,
  loadSignalFeedback,
  recordSignalFeedback,
  saveSignalFeedback,
  simulateWorkspaceTwin,
  traceNeighborhood,
  type CouncilProposal,
  type SignalFeedbackAction,
  type TwinIntervention,
} from "@/lib/mind/frontier";
import type { Workspace } from "@/lib/mind/types";
import { FrontierGraphSvg } from "./frontier-graph-svg";
import { FrontierKpi as Kpi, FrontierTwinCard as TwinCard } from "./frontier-panels";
import {
  DecisionMemoryCopyButton,
  FrontierBlueprintPanel,
  FrontierBriefBanner,
  FrontierShortestPathTool,
} from "./frontier-phase2-panels";
import { FrontierPhase3Lab } from "./frontier-phase3-panels";
import { FrontierScienceSpine } from "./frontier-science-panels";
import { FrontierWorkflowDag } from "./frontier-workflow-dag";
import { FrontierArenaPanel } from "./frontier-arena-panel";
import { FrontierSovereigntyPanel } from "./frontier-sovereignty-panel";
import { FRONTIER_TAB_EVENT } from "./os-shell-events";
import { OsShellRail } from "./os-shell-rail";

function badgeTone(sev: "info" | "warn" | "critical" | "support" | "caution" | "block"): string {
  if (sev === "critical" || sev === "block") return "border-red-500/40 bg-red-500/10 text-red-300";
  if (sev === "warn" || sev === "caution") return "border-amber-500/40 bg-amber-500/10 text-amber-200";
  if (sev === "support") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-200";
  return "border-sky-500/30 bg-sky-500/10 text-sky-200";
}

type TabId = "signals" | "graph" | "twin" | "blueprint" | "council" | "timeline" | "lab" | "science" | "workflows" | "arena" | "sovereignty";
const TABS: Array<{ id: TabId; label: string }> = [
  { id: "signals", label: "Signals & Goals" },
  { id: "graph", label: "Knowledge Graph" },
  { id: "twin", label: "Digital Twin" },
  { id: "blueprint", label: "Blueprints" },
  { id: "workflows", label: "Workflows DAG" },
  { id: "council", label: "Decision Council" },
  { id: "arena", label: "Model Arena" },
  { id: "timeline", label: "Timeline" },
  { id: "lab", label: "Intelligence Lab" },
  { id: "science", label: "Scientific Spine" },
  { id: "sovereignty", label: "Sovereignty & Brief" },
];

export function FrontierObservatory({
  ws,
  setWs,
  ownerId = null,
}: {
  ws: Workspace;
  setWs?: Dispatch<SetStateAction<Workspace>>;
  ownerId?: string | null;
}) {
  const [tab, setTab] = useState<TabId>("signals");
  const selectTab = (next: TabId) => {
    setTab(next);
    if (typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("tab", next);
        window.history.replaceState(null, "", url.toString());
      } catch {
        // history unavailable
      }
    }
  };
  useEffect(() => {
    const valid = new Set<string>(TABS.map((t) => t.id));
    try {
      const fromUrl = new URLSearchParams(window.location.search).get("tab");
      const queued = sessionStorage.getItem("adrian:frontier-jump-tab");
      if (queued && valid.has(queued)) {
        sessionStorage.removeItem("adrian:frontier-jump-tab");
        selectTab(queued as TabId);
      } else if (fromUrl && valid.has(fromUrl)) {
        setTab(fromUrl as TabId);
      }
    } catch {
      // storage/history unavailable
    }
    const onTab = (e: Event) => {
      const next = (e as CustomEvent<{ tab?: string }>).detail?.tab;
      if (next && valid.has(next)) selectTab(next as TabId);
    };
    const onPopState = () => {
      const fromUrl = new URLSearchParams(window.location.search).get("tab");
      if (fromUrl && valid.has(fromUrl)) setTab(fromUrl as TabId);
    };
    window.addEventListener(FRONTIER_TAB_EVENT, onTab);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener(FRONTIER_TAB_EVENT, onTab);
      window.removeEventListener("popstate", onPopState);
    };
  }, []);
  const [capturedNow] = useState(() => new Date().toISOString());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState(() => loadSignalFeedback(ownerId));

  // Digital Twin counterfactual state
  const [horizonHours, setHorizonHours] = useState(24);
  const [simHalt, setSimHalt] = useState<boolean>(ws.halted);
  const [pausedScheduleIds, setPausedScheduleIds] = useState<string[]>([]);
  const [dailyBudget, setDailyBudget] = useState("20000");
  const [virtualJobInterval, setVirtualJobInterval] = useState("");

  // Decision Council form state
  const [proposal, setProposal] = useState<CouncilProposal>({
    title: "Promote recurring research workflow to a skill",
    description: "Reuse a verified multi-step workflow without modifying live agent permissions.",
    category: "workflow",
    reversible: true,
    hasTestsOrVerification: true,
    hasExternalDataRelease: false,
    estimatedDailyTokens: 4000,
    dailyTokenBudget: 20000,
  });

  // Timeline filters
  const [timelineSearch, setTimelineSearch] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(false);

  const snapshot = useMemo(
    () => analyzeWorkspaceFrontier(ws, { now: capturedNow, horizonHours: 24 }),
    [ws, capturedNow],
  );
  const rankedSignals = useMemo(
    () => applySignalFeedback(snapshot.predictive.opportunities, feedback, capturedNow),
    [snapshot.predictive.opportunities, feedback, capturedNow],
  );
  const forecasts = useMemo(
    () => forecastProjectMilestones(ws, { now: capturedNow, windowDays: 14 }),
    [ws, capturedNow],
  );
  const onSignalAction = (opp: typeof snapshot.predictive.opportunities[number], action: SignalFeedbackAction) => {
    setFeedback((cur) => {
      const next = recordSignalFeedback(cur, opp, action, { now: capturedNow });
      saveSignalFeedback(ownerId, next);
      return next;
    });
  };
  const resetSignalFeedback = () => {
    const empty = emptySignalFeedback();
    saveSignalFeedback(ownerId, empty);
    setFeedback(empty);
  };

  const effectiveFocusId = focusId && snapshot.graph.nodes.some((n) => n.id === focusId)
    ? focusId
    : snapshot.graph.nodes[0]?.id ?? null;

  const neighborhood = useMemo(
    () => (effectiveFocusId ? traceNeighborhood(snapshot.graph, effectiveFocusId, 2, 27) : { nodes: [], edges: [] }),
    [snapshot.graph, effectiveFocusId],
  );

  const twinInterventions = useMemo<TwinIntervention[]>(() => {
    const list: TwinIntervention[] = [];
    if (simHalt !== ws.halted) list.push({ kind: "toggle_halt", halted: simHalt });
    for (const id of pausedScheduleIds) list.push({ kind: "pause_schedule", scheduleId: id });
    const virtualMins = Number(virtualJobInterval);
    if (virtualJobInterval.trim() && Number.isFinite(virtualMins) && virtualMins >= 5) {
      list.push({
        kind: "add_virtual_schedule",
        id: "virtual-stress-job",
        name: "Virtual what-if job",
        agentId: ws.agents.find((a) => !a.archived)?.id ?? null,
        intervalMinutes: virtualMins,
        overlapPolicy: "wait",
      });
    }
    return list;
  }, [simHalt, ws.halted, ws.agents, pausedScheduleIds, virtualJobInterval]);

  const twin = useMemo(() => {
    const budget = Number(dailyBudget);
    return simulateWorkspaceTwin(ws, {
      now: capturedNow,
      horizonHours,
      dailyTokenBudget: dailyBudget.trim() && Number.isFinite(budget) && budget >= 0 ? budget : null,
      interventions: twinInterventions,
    });
  }, [ws, capturedNow, horizonHours, dailyBudget, twinInterventions]);

  const council = useMemo(() => evaluateDecisionCouncil(proposal, ws), [proposal, ws]);

  const timeline = useMemo(
    () => buildActivityTimeline(ws, { search: timelineSearch, onlyIssues, includeTemporaryChats: false, limit: 80 }),
    [ws, timelineSearch, onlyIssues],
  );

  const togglePausedSchedule = (id: string) => {
    setPausedScheduleIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const exportSnapshotJson = () => {
    const payload = {
      schema: "adrians-mind-frontier-snapshot/v1",
      capturedAt: capturedNow,
      activeTab: tab,
      graphStats: snapshot.graph.stats,
      twin: {
        horizonHours,
        baselineRisk: twin.baseline.riskScore,
        counterfactualRisk: twin.counterfactual.riskScore,
        deltaRisk: twin.delta.riskScore,
      },
      signals: rankedSignals.visible.map((s) => ({
        id: s.id,
        severity: s.severity,
        category: s.category,
        title: s.title,
        compositeScore: s.score.composite,
      })),
      suppressedSignalCount: rankedSignals.suppressedCount,
      forecastCount: forecasts.length,
      timelineTotalMatched: snapshot.timeline.totalMatched,
      causalChainCount: snapshot.timeline.causalGroups.length,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `adrian-frontier-${capturedNow.slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <OsShellRail active="frontier" />
      <header className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-indigo-400/20 bg-gradient-to-br from-indigo-500/10 via-slate-900/60 to-sky-500/5 p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-sky-300">Adrian&apos;s Mind OS · Intelligence Frontier</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Frontier Observatory</h1>
          <p className="mt-1 max-w-2xl text-xs text-muted">
            Local knowledge graph, digital twin, blueprints, decision council, hybrid search, contradictions, evals, and encrypted backup. Temporary chats excluded; secrets redacted.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={exportSnapshotJson}
            data-testid="frontier-export-json"
            className="inline-flex min-h-10 items-center rounded-xl border border-sky-400/35 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/20"
          >
            Export JSON
          </button>
          <Link to="/dashboard" className="inline-flex min-h-10 items-center rounded-xl border border-line px-3 text-xs hover:bg-white/5">Command Nexus</Link>
          <Link to="/" className="inline-flex min-h-10 items-center rounded-xl border border-line px-3 text-xs hover:bg-white/5">Back to Chat</Link>
        </div>
      </header>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Frontier summary metrics">
        <Kpi label="Graph" value={`${snapshot.graph.stats.nodeCount} nodes`} sub={`${snapshot.graph.stats.edgeCount} edges · ${snapshot.graph.stats.bridgeCount} bridges`} />
        <Kpi label="24h Twin Risk" value={`${twin.counterfactual.riskScore}/100`} sub={`Δ ${twin.delta.riskScore >= 0 ? "+" : ""}${twin.delta.riskScore} vs baseline`} />
        <Kpi label="Signals" value={`${rankedSignals.visible.length}`} sub={`${rankedSignals.suppressedCount} snoozed/dismissed`} />
        <Kpi label="Timeline" value={`${snapshot.timeline.totalMatched}`} sub={`${snapshot.timeline.causalGroups.length} causal chains`} />
      </section>

      <FrontierBriefBanner snapshot={snapshot} />

      <div
        role="tablist"
        aria-label="Frontier views"
        className="flex flex-wrap gap-1 border-b border-line pb-2"
        onKeyDown={(e) => {
          const idx = TABS.findIndex((t) => t.id === tab);
          let nextId: TabId | null = null;
          if (e.key === "ArrowRight") nextId = TABS[(idx + 1) % TABS.length].id;
          else if (e.key === "ArrowLeft") nextId = TABS[(idx - 1 + TABS.length) % TABS.length].id;
          else if (e.key === "Home") nextId = TABS[0].id;
          else if (e.key === "End") nextId = TABS[TABS.length - 1].id;
          if (nextId) {
            e.preventDefault();
            selectTab(nextId);
            requestAnimationFrame(() => document.getElementById(`frontier-tab-${nextId}`)?.focus());
          }
        }}
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`frontier-tab-${t.id}`}
            role="tab"
            type="button"
            tabIndex={tab === t.id ? 0 : -1}
            aria-selected={tab === t.id}
            aria-controls={`frontier-panel-${t.id}`}
            onClick={() => selectTab(t.id)}
            className={`min-h-10 rounded-panel px-3 text-xs font-medium transition ${
              tab === t.id ? "bg-white/10 text-fg ring-1 ring-line" : "text-muted hover:bg-white/5 hover:text-fg"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "signals" && (
        <section id="frontier-panel-signals" role="tabpanel" aria-labelledby="frontier-tab-signals" className="space-y-4">
          {rankedSignals.suppressedCount > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-white/[0.02] px-3 py-2 text-xs text-muted">
              <span>{rankedSignals.suppressedCount} signal(s) snoozed or dismissed based on your feedback.</span>
              <button type="button" onClick={resetSignalFeedback} className="min-h-7 rounded border border-line px-2 text-[11px] text-fg hover:bg-white/5">Reset feedback</button>
            </div>
          )}
          {rankedSignals.visible.length === 0 ? (
            <div className="rounded-2xl border border-line p-5 text-sm text-muted">No visible risk anomalies or cross-project signals in the current workspace snapshot.</div>
          ) : (
            <div className="grid gap-3">
              {rankedSignals.visible.map((opp) => (
                <article key={opp.id} className="rounded-2xl border border-line bg-white/[0.02] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wider ${badgeTone(opp.severity)}`}>{opp.severity}</span>
                      <span className="text-[11px] uppercase tracking-wider text-muted">{opp.category.replace(/_/g, " ")}</span>
                      {rankedSignals.acceptedIds.includes(opp.id) && <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200">Accepted</span>}
                    </div>
                    <span className="text-xs font-semibold tabular-nums text-fg">Score {opp.score.composite}/100</span>
                  </div>
                  <h2 className="mt-2 text-sm font-medium">{opp.title}</h2>
                  <p className="mt-1 text-xs text-muted">{opp.summary}</p>
                  <p className="mt-2 text-xs text-sky-200/90">Next: {opp.recommendedAction}</p>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-muted">
                      Value {opp.score.value} · Feasibility {opp.score.feasibility} · Urgency {opp.score.urgency} · Confidence {opp.score.confidence} · Risk {opp.score.risk} · Evidence: {opp.evidenceIds.join(", ") || "none"}
                    </p>
                    <div className="flex gap-1.5">
                      <button type="button" onClick={() => onSignalAction(opp, "accepted")} className="min-h-7 rounded border border-emerald-500/35 px-2 text-[10px] text-emerald-200 hover:bg-emerald-500/10">Accept</button>
                      <button type="button" onClick={() => onSignalAction(opp, "snoozed")} className="min-h-7 rounded border border-amber-500/35 px-2 text-[10px] text-amber-200 hover:bg-amber-500/10">Snooze 7d</button>
                      <button type="button" onClick={() => onSignalAction(opp, "dismissed")} className="min-h-7 rounded border border-line px-2 text-[10px] text-muted hover:bg-white/5">Dismiss</button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
          <div className="rounded-2xl border border-line bg-white/[0.02] p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Project Goal Critical Path &amp; Velocity Forecast (14d)</h2>
            {snapshot.predictive.goalHealth.length === 0 ? (
              <p className="mt-2 text-xs text-muted">No active projects found.</p>
            ) : (
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {snapshot.predictive.goalHealth.map((g) => {
                  const f = forecasts.find((row) => row.projectId === g.projectId);
                  return (
                    <div key={g.projectId} className="rounded-xl border border-line/70 bg-bg/40 p-3 text-xs">
                      <div className="flex justify-between font-medium"><span>{g.projectName}</span><span className="tabular-nums">{g.completionPct}%</span></div>
                      <p className="mt-1 text-muted">{g.doneTasks}/{g.totalTasks} done · depth {g.criticalPathDepth} · {g.blockedTaskIds.length} blocked · {g.cycles.length} cycle(s)</p>
                      {f && <p className={`mt-1 text-[11px] ${f.confidence === "observed" ? "text-sky-300" : "text-muted"}`}>{f.summary}</p>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {tab === "graph" && (
        <section id="frontier-panel-graph" role="tabpanel" aria-labelledby="frontier-tab-graph" className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label htmlFor="frontier-focus" className="text-muted">Focus entity:</label>
            <select
              id="frontier-focus"
              value={effectiveFocusId ?? ""}
              onChange={(e) => setFocusId(e.target.value)}
              className="min-h-9 rounded-panel border border-line bg-bg px-2 text-xs text-fg"
            >
              {snapshot.graph.nodes.slice(0, 60).map((n) => (
                <option key={n.id} value={n.id}>[{n.kind}] {n.label}</option>
              ))}
            </select>
          </div>
          <FrontierGraphSvg nodes={neighborhood.nodes} edges={neighborhood.edges} focusId={effectiveFocusId} onSelect={setFocusId} />
          <FrontierShortestPathTool graph={snapshot.graph} focusId={effectiveFocusId} />
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-panel border border-line p-4">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Cross-Project Concept Bridges ({snapshot.graph.bridges.length})</h2>
              {snapshot.graph.bridges.length === 0 ? <p className="mt-2 text-xs text-muted">Need 2+ projects sharing concept terms.</p> : (
                <ul className="mt-2 space-y-2 text-xs">
                  {snapshot.graph.bridges.map((b) => (
                    <li key={b.id} className="rounded border border-line/70 p-2">
                      <span className="font-medium">{b.projectA} ↔ {b.projectB}</span> <span className="text-muted">({b.score})</span>
                      <p className="mt-0.5 text-muted">{b.sharedConcepts.join(", ")}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="rounded-panel border border-line p-4">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Orphans &amp; Broken Links ({snapshot.graph.orphans.length})</h2>
              {snapshot.graph.orphans.length === 0 ? <p className="mt-2 text-xs text-muted">No unlinked entities or broken schedules.</p> : (
                <ul className="mt-2 space-y-2 text-xs">
                  {snapshot.graph.orphans.slice(0, 10).map((o) => (
                    <li key={o.nodeId} className="rounded border border-line/70 p-2">
                      <span className={`mr-2 rounded border px-1.5 py-0.5 text-[10px] uppercase ${badgeTone(o.severity)}`}>{o.kind}</span>
                      <span className="font-medium">{o.label}</span>
                      <p className="mt-0.5 text-muted">{o.reason}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      )}

      {tab === "blueprint" && (
        <section id="frontier-panel-blueprint" role="tabpanel" aria-labelledby="frontier-tab-blueprint">
          <FrontierBlueprintPanel ws={ws} setWs={setWs} capturedNow={capturedNow} />
        </section>
      )}

      {tab === "twin" && (
        <section id="frontier-panel-twin" role="tabpanel" aria-labelledby="frontier-tab-twin" className="space-y-4">
          <div className="grid gap-3 rounded-panel border border-line p-4 md:grid-cols-3">
            <label className="text-xs">
              <span className="text-muted">Horizon: {horizonHours}h</span>
              <input type="range" min={1} max={168} value={horizonHours} onChange={(e) => setHorizonHours(Number(e.target.value))} className="mt-2 w-full" />
            </label>
            <label className="text-xs">
              <span className="text-muted">Daily token budget (blank = none)</span>
              <input type="number" min={0} value={dailyBudget} onChange={(e) => setDailyBudget(e.target.value)} className="mt-1 block min-h-9 w-full rounded border border-line bg-bg px-2 text-xs" />
            </label>
            <label className="text-xs">
              <span className="text-muted">Stress-test new job interval (min)</span>
              <input type="number" min={5} max={10080} placeholder="e.g. 15" value={virtualJobInterval} onChange={(e) => setVirtualJobInterval(e.target.value)} className="mt-1 block min-h-9 w-full rounded border border-line bg-bg px-2 text-xs" />
            </label>
            <label className="flex items-center gap-2 text-xs md:col-span-3">
              <input type="checkbox" checked={simHalt} onChange={(e) => setSimHalt(e.target.checked)} />
              Simulate workspace halt ON (live halt state is untouched)
            </label>
            {ws.schedules.length > 0 && (
              <div className="flex flex-wrap gap-2 md:col-span-3">
                {ws.schedules.slice(0, 8).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => togglePausedSchedule(s.id)}
                    className={`rounded border px-2 py-1 text-[11px] ${pausedScheduleIds.includes(s.id) ? "border-amber-500/50 bg-amber-500/15 text-amber-200" : "border-line text-muted"}`}
                  >
                    {pausedScheduleIds.includes(s.id) ? "Paused in twin:" : "Pause in twin:"} {s.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <TwinCard title="Baseline" proj={twin.baseline} />
            <TwinCard title={`Counterfactual (${twin.appliedInterventions} intervention(s))`} proj={twin.counterfactual} />
          </div>
        </section>
      )}

      {tab === "council" && (
        <section id="frontier-panel-council" role="tabpanel" aria-labelledby="frontier-tab-council" className="grid gap-4 md:grid-cols-2">
          <div className="space-y-3 rounded-panel border border-line p-4 text-xs">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Evaluate Proposal (Deterministic Policy Council)</h2>
            <label className="block"><span className="text-muted">Title</span>
              <input value={proposal.title} onChange={(e) => setProposal((p) => ({ ...p, title: e.target.value }))} className="mt-1 min-h-9 w-full rounded border border-line bg-bg px-2 text-xs" />
            </label>
            <label className="block"><span className="text-muted">Description / rationale</span>
              <textarea rows={3} value={proposal.description} onChange={(e) => setProposal((p) => ({ ...p, description: e.target.value }))} className="mt-1 w-full rounded border border-line bg-bg p-2 text-xs" />
            </label>
            <label className="block"><span className="text-muted">Category</span>
              <select value={proposal.category} onChange={(e) => setProposal((p) => ({ ...p, category: e.target.value as CouncilProposal["category"] }))} className="mt-1 min-h-9 w-full rounded border border-line bg-bg px-2 text-xs">
                {["workflow", "schedule", "agent_change", "feature", "procurement", "financial-operations", "contracts", "external-representation"].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <div className="flex flex-wrap gap-4 pt-1">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={proposal.reversible} onChange={(e) => setProposal((p) => ({ ...p, reversible: e.target.checked }))} /> Reversible</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={Boolean(proposal.hasTestsOrVerification)} onChange={(e) => setProposal((p) => ({ ...p, hasTestsOrVerification: e.target.checked }))} /> Has verification</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={Boolean(proposal.hasExternalDataRelease)} onChange={(e) => setProposal((p) => ({ ...p, hasExternalDataRelease: e.target.checked }))} /> External data release</label>
            </div>
          </div>
          <div className="space-y-3 rounded-panel border border-line p-4 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{council.verdict.replace(/_/g, " ")}</h2>
              <span className="tabular-nums text-muted">Overall {council.overallScore}/100</span>
            </div>
            <p className="text-muted">{council.nextStep}</p>
            <DecisionMemoryCopyButton decision={council} capturedNow={capturedNow} setWs={setWs} />
            <div className="space-y-2">
              {council.lenses.map((l) => (
                <div key={l.lens} className="rounded border border-line/70 p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{l.label}</span>
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] uppercase ${badgeTone(l.verdict)}`}>{l.verdict} · {l.score}</span>
                  </div>
                  <p className="mt-1 text-muted">{l.reasons[0] ?? l.missingEvidence[0] ?? ""}</p>
                </div>
              ))}
            </div>
            {council.tensions.length > 0 && (
              <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2.5 text-amber-200">
                <p className="font-medium">Dissent detected</p>
                {council.tensions.map((t, i) => <p key={i} className="mt-0.5">{t.summary}</p>)}
              </div>
            )}
          </div>
        </section>
      )}

      {tab === "timeline" && (
        <section id="frontier-panel-timeline" role="tabpanel" aria-labelledby="frontier-tab-timeline" className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <input type="search" value={timelineSearch} onChange={(e) => setTimelineSearch(e.target.value)} placeholder="Search events…" className="min-h-9 rounded-panel border border-line bg-bg px-3 text-xs" />
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> Issues only</label>
            <span className="text-muted">{timeline.totalMatched} event(s) · {timeline.excludedTemporaryChats} temp chat(s) hidden</span>
          </div>
          {timeline.dailyCadence.length > 0 && (
            <div className="flex items-end gap-1 rounded-panel border border-line p-3" aria-label="14-day activity cadence">
              {(() => {
                const peak = Math.max(1, ...timeline.dailyCadence.map((d) => d.count));
                return timeline.dailyCadence.map((d) => (
                  <div key={d.day} title={`${d.day}: ${d.count} events (${d.issueCount} issues)`} className="flex flex-1 flex-col items-center gap-1">
                    <div className="w-full rounded-t bg-sky-400/70" style={{ height: `${Math.max(4, Math.round((d.count / peak) * 44))}px` }} />
                    <span className="text-[9px] text-muted">{d.day.slice(5)}</span>
                  </div>
                ));
              })()}
            </div>
          )}
          <div className="space-y-2">
            {timeline.items.length === 0 ? <p className="rounded-panel border border-line p-4 text-xs text-muted">No matching events yet.</p> : timeline.items.map((item) => (
              <div key={item.id} className="rounded-panel border border-line/80 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] uppercase ${badgeTone(item.severity)}`}>{item.kind.replace(/_/g, " ")}</span>
                    <span className="font-medium">{item.title}</span>
                  </div>
                  <time className="text-[11px] tabular-nums text-muted">{item.at.slice(0, 19).replace("T", " ")}Z</time>
                </div>
                <p className="mt-1 text-muted">{item.detail}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {tab === "lab" && (
        <section id="frontier-panel-lab" role="tabpanel" aria-labelledby="frontier-tab-lab">
          <FrontierPhase3Lab ws={ws} />
        </section>
      )}
      {tab === "science" && (
        <section id="frontier-panel-science" role="tabpanel" aria-labelledby="frontier-tab-science">
          <FrontierScienceSpine ws={ws} />
        </section>
      )}
      {tab === "workflows" && (
        <section id="frontier-panel-workflows" role="tabpanel" aria-labelledby="frontier-tab-workflows">
          <FrontierWorkflowDag />
        </section>
      )}
      {tab === "arena" && (
        <section id="frontier-panel-arena" role="tabpanel" aria-labelledby="frontier-tab-arena">
          <FrontierArenaPanel />
        </section>
      )}
      {tab === "sovereignty" && (
        <section id="frontier-panel-sovereignty" role="tabpanel" aria-labelledby="frontier-tab-sovereignty">
          <FrontierSovereigntyPanel ws={ws} ownerId={ownerId} />
        </section>
      )}
    </div>
  );
}
