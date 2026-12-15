import { learnedWorkflows } from "../workflow-skills.ts";
import type { Project, Workspace } from "../types.ts";
import type { DigitalTwinResult } from "./digital-twin.ts";
import type { WorkspaceKnowledgeGraph } from "./knowledge-graph.ts";

export type SignalCategory =
  | "schedule_risk"
  | "run_failure_cluster"
  | "approval_bottleneck"
  | "cost_velocity"
  | "memory_hygiene"
  | "cross_project_leverage"
  | "goal_alignment";

export type OpportunityScore = {
  value: number;
  feasibility: number;
  urgency: number;
  confidence: number;
  risk: number;
  composite: number;
};

export type PredictiveOpportunity = {
  id: string;
  category: SignalCategory;
  severity: "info" | "warn" | "critical";
  title: string;
  summary: string;
  recommendedAction: string;
  evidenceIds: string[];
  score: OpportunityScore;
};

export type ProjectGoalHealth = {
  projectId: string;
  projectName: string;
  totalTasks: number;
  doneTasks: number;
  doingTasks: number;
  todoTasks: number;
  completionPct: number;
  criticalPathDepth: number;
  blockedTaskIds: string[];
  cycles: string[][];
};

export type PredictiveReport = {
  engine: "deterministic-predictive-v1";
  generatedAt: string;
  opportunities: PredictiveOpportunity[];
  goalHealth: ProjectGoalHealth[];
  metrics: {
    totalSignals: number;
    criticalCount: number;
    warnCount: number;
    infoCount: number;
    projectsWithCycles: number;
    workflowCandidates: number;
  };
};

function clamp100(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n)));
}

export function scoreOpportunity(input: Omit<OpportunityScore, "composite">): OpportunityScore {
  const value = clamp100(input.value);
  const feasibility = clamp100(input.feasibility);
  const urgency = clamp100(input.urgency);
  const confidence = clamp100(input.confidence);
  const risk = clamp100(input.risk);
  const composite = clamp100((value * 0.32) + (feasibility * 0.22) + (urgency * 0.24) + (confidence * 0.22) - (risk * 0.14));
  return { value, feasibility, urgency, confidence, risk, composite };
}

export function analyzeProjectGoalHealth(project: Project): ProjectGoalHealth {
  const tasks = project.tasks ?? [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const doneTasks = tasks.filter((t) => t.status === "done").length;
  const doingTasks = tasks.filter((t) => t.status === "doing").length;
  const todoTasks = tasks.filter((t) => t.status === "todo").length;
  const blockedTaskIds = tasks
    .filter((t) => t.status !== "done" && (t.dependsOn ?? []).some((dep) => {
      const target = byId.get(dep);
      return !target || target.status !== "done";
    }))
    .map((t) => t.id);

  // 3-color DFS cycle detection + DAG depth memoization.
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const depthMemo = new Map<string, number>();

  const dfs = (id: string): number => {
    const state = color.get(id) ?? 0;
    if (state === 2) return depthMemo.get(id) ?? 1;
    if (state === 1) {
      const start = stack.indexOf(id);
      if (start >= 0 && cycles.length < 10) cycles.push([...stack.slice(start), id]);
      return 0;
    }
    color.set(id, 1);
    stack.push(id);
    const task = byId.get(id);
    let maxDep = 0;
    for (const dep of task?.dependsOn ?? []) {
      if (byId.has(dep)) maxDep = Math.max(maxDep, dfs(dep));
    }
    stack.pop();
    color.set(id, 2);
    const depth = maxDep + 1;
    depthMemo.set(id, depth);
    return depth;
  };

  let criticalPathDepth = 0;
  for (const task of tasks) criticalPathDepth = Math.max(criticalPathDepth, dfs(task.id));

  return {
    projectId: project.id,
    projectName: project.name,
    totalTasks: tasks.length,
    doneTasks,
    doingTasks,
    todoTasks,
    completionPct: tasks.length ? clamp100((doneTasks / tasks.length) * 100) : 0,
    criticalPathDepth,
    blockedTaskIds,
    cycles,
  };
}

export function discoverPredictiveOpportunities(
  ws: Workspace,
  graph: WorkspaceKnowledgeGraph,
  twin: DigitalTwinResult,
  options: { now?: string; maxItems?: number } = {},
): PredictiveReport {
  const parsedNow = options.now ? Date.parse(options.now) : Date.now();
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const maxItems = Number.isFinite(options.maxItems) ? Math.max(1, Math.min(80, Math.floor(options.maxItems ?? 30))) : 30;
  const opportunities: PredictiveOpportunity[] = [];

  // 1. Schedule risk from Digital Twin + missed occurrences
  for (const job of ws.schedules) {
    if (!job.enabled) continue;
    const missed = (job.occurrences ?? []).reduce((sum, occ) => sum + (typeof occ.missedCount === "number" && Number.isFinite(occ.missedCount) ? occ.missedCount : 0), 0);
    if (missed >= 2 || job.lastError) {
      opportunities.push({
        id: `sig:sched:${job.id}`,
        category: "schedule_risk",
        severity: missed >= 5 ? "critical" : "warn",
        title: `Schedule "${job.name}" shows drift or errors`,
        summary: `${missed} missed occurrence(s)${job.lastError ? `; last error: ${job.lastError.slice(0, 90)}` : ""}.`,
        recommendedAction: "Test interval adjustment or pause inside Digital Twin before changing live cadence.",
        evidenceIds: [`schedule:${job.id}`],
        score: scoreOpportunity({ value: 82, feasibility: 90, urgency: missed >= 5 ? 92 : 70, confidence: 95, risk: 15 }),
      });
    }
  }
  if (twin.baseline.queuedBackpressure > 0 || twin.baseline.blockedMissingAgent > 0) {
    opportunities.push({
      id: "sig:twin:backpressure",
      category: "schedule_risk",
      severity: twin.baseline.blockedMissingAgent > 0 ? "critical" : "warn",
      title: `Twin projects ${twin.baseline.queuedBackpressure} queued collision(s) and ${twin.baseline.blockedMissingAgent} orphaned firing(s)`,
      summary: `Within the next ${twin.horizonHours}h horizon, current cadence exceeds single-run pacing or targets archived/missing agents.`,
      recommendedAction: "Widen polling intervals or reassign orphaned schedules in Digital Twin.",
      evidenceIds: twin.baseline.events.filter((e) => e.outcome === "queued_backpressure" || e.outcome === "blocked_missing_agent").slice(0, 5).map((e) => `schedule:${e.scheduleId}`),
      score: scoreOpportunity({ value: 88, feasibility: 85, urgency: 84, confidence: 90, risk: 18 }),
    });
  }

  // 2. Run failure clusters per agent
  const failuresByAgent = new Map<string, string[]>();
  for (const run of ws.runs) {
    if (run.state === "failed" || run.stopDispatchOutcome === "outcome_unknown") {
      const list = failuresByAgent.get(run.agentId) ?? [];
      list.push(`run:${run.id}`);
      failuresByAgent.set(run.agentId, list);
    }
  }
  for (const [agentId, runIds] of failuresByAgent) {
    if (runIds.length < 2) continue;
    opportunities.push({
      id: `sig:fail:${agentId}`,
      category: "run_failure_cluster",
      severity: runIds.length >= 4 ? "critical" : "warn",
      title: `Repeated failure cluster on agent ${agentId}`,
      summary: `${runIds.length} failed or unknown-outcome runs detected for this agent.`,
      recommendedAction: "Inspect run evidence and verify tool permissions or step limits before re-enabling schedules.",
      evidenceIds: runIds.slice(0, 6),
      score: scoreOpportunity({ value: 85, feasibility: 75, urgency: runIds.length >= 4 ? 90 : 72, confidence: 92, risk: 20 }),
    });
  }

  // 3. Approval & recovery bottlenecks
  const staleApprovals = ws.runs.filter((r) => r.state === "waiting_approval" && (nowMs - Date.parse(r.updatedAt)) > 60 * 60_000);
  if (staleApprovals.length > 0) {
    opportunities.push({
      id: "sig:approval:stale",
      category: "approval_bottleneck",
      severity: "warn",
      title: `${staleApprovals.length} agent run(s) waiting over 1 hour for approval`,
      summary: "Pending approvals block downstream work and can expire past the 5-minute grant window.",
      recommendedAction: "Review pending approval bindings or cancel stale runs explicitly.",
      evidenceIds: staleApprovals.slice(0, 5).map((r) => `run:${r.id}`),
      score: scoreOpportunity({ value: 78, feasibility: 92, urgency: 80, confidence: 96, risk: 10 }),
    });
  }
  const openRecovery = (ws.recovery ?? []).filter((r) => r.state === "open");
  if (openRecovery.length > 0) {
    opportunities.push({
      id: "sig:recovery:open",
      category: "approval_bottleneck",
      severity: openRecovery.length >= 3 ? "critical" : "info",
      title: `${openRecovery.length} open recovery item(s) need triage`,
      summary: "Unresolved recovery items can mask dropped writes or failed external handoffs.",
      recommendedAction: "Verify or dismiss resolved items inside the recovery inbox.",
      evidenceIds: openRecovery.slice(0, 5).map((r) => `recovery:${r.id}`),
      score: scoreOpportunity({ value: 72, feasibility: 86, urgency: openRecovery.length >= 3 ? 78 : 55, confidence: 95, risk: 12 }),
    });
  }

  // 4. Cost velocity (strictly observed actual receipts only)
  const actuals = ws.usage
    .filter((u) => u.kind === "actual" && Number.isFinite(u.promptTokens) && Number.isFinite(u.completionTokens) && Number.isFinite(Date.parse(u.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (actuals.length >= 6) {
    const mid = Math.floor(actuals.length / 2);
    const prevAvg = actuals.slice(0, mid).reduce((s, u) => s + (u.promptTokens ?? 0) + (u.completionTokens ?? 0), 0) / mid;
    const recentAvg = actuals.slice(mid).reduce((s, u) => s + (u.promptTokens ?? 0) + (u.completionTokens ?? 0), 0) / (actuals.length - mid);
    if (prevAvg > 0 && recentAvg >= prevAvg * 1.4) {
      const pct = Math.round(((recentAvg - prevAvg) / prevAvg) * 100);
      opportunities.push({
        id: "sig:cost:velocity",
        category: "cost_velocity",
        severity: pct >= 80 ? "warn" : "info",
        title: `Observed token burn increased ${pct}% across recent actual receipts`,
        summary: `Average receipt rose from ${Math.round(prevAvg)} to ${Math.round(recentAvg)} tokens (${actuals.length} actual samples).`,
        recommendedAction: "Review context budget limits, model tier selection, and long-running prompt history.",
        evidenceIds: actuals.slice(-4).map((u) => `usage:${u.id}`),
        score: scoreOpportunity({ value: 76, feasibility: 80, urgency: 68, confidence: 82, risk: 12 }),
      });
    }
  }

  // 5. Institutional memory hygiene
  const overdueReviews = ws.memories.filter((m) => !m.archived && m.reviewAt && Number.isFinite(Date.parse(m.reviewAt)) && Date.parse(m.reviewAt) <= nowMs);
  if (overdueReviews.length > 0) {
    opportunities.push({
      id: "sig:memory:overdue",
      category: "memory_hygiene",
      severity: "info",
      title: `${overdueReviews.length} saved memory note(s) passed review date`,
      summary: "Stale assumptions can silently steer future turns until reviewed or superseded.",
      recommendedAction: "Re-confirm or supersede outdated notes with institutional provenance.",
      evidenceIds: overdueReviews.slice(0, 5).map((m) => `memory:${m.id}`),
      score: scoreOpportunity({ value: 66, feasibility: 94, urgency: 58, confidence: 98, risk: 8 }),
    });
  }

  // 6. Cross-project leverage & reusable workflow promotion (reusing learnedWorkflows)
  for (const bridge of graph.bridges.slice(0, 3)) {
    opportunities.push({
      id: `sig:bridge:${bridge.id}`,
      category: "cross_project_leverage",
      severity: "info",
      title: `Cross-project bridge between ${bridge.projectA} and ${bridge.projectB}`,
      summary: `Shared concepts (${bridge.sharedConcepts.slice(0, 4).join(", ")}) indicate reusable knowledge or templates.`,
      recommendedAction: "Consolidate shared instructions or documents into a reusable global skill or reference note.",
      evidenceIds: bridge.sourceNodeIds.slice(0, 5),
      score: scoreOpportunity({ value: 60 + Math.round(bridge.score * 0.25), feasibility: 78, urgency: 36, confidence: 72, risk: 10 }),
    });
  }
  const workflows = learnedWorkflows(ws.chats).filter((w) => w.count >= 2 && w.id.includes("-then-"));
  for (const wf of workflows.slice(0, 2)) {
    opportunities.push({
      id: `sig:workflow:${wf.id}`,
      category: "cross_project_leverage",
      severity: "info",
      title: `Promote recurring sequence "${wf.content.title}" to a skill`,
      summary: `Observed ${wf.count} times across eligible non-temporary conversations.`,
      recommendedAction: "Review and save this draft sequence in Skills to make it one-click reusable.",
      evidenceIds: [`workflow:${wf.id}`],
      score: scoreOpportunity({ value: 74, feasibility: 88, urgency: 40, confidence: 86, risk: 8 }),
    });
  }

  // 7. Project goal-to-task dependency health & cycles
  const goalHealth = ws.projects
    .filter((p) => !p.archived && p.lifecycle !== "archived")
    .map(analyzeProjectGoalHealth);
  for (const gh of goalHealth) {
    if (gh.cycles.length > 0) {
      opportunities.push({
        id: `sig:cycle:${gh.projectId}`,
        category: "goal_alignment",
        severity: "critical",
        title: `Task dependency cycle detected in "${gh.projectName}"`,
        summary: `Cycle ${gh.cycles[0]!.join(" -> ")} prevents tasks from becoming unblocked.`,
        recommendedAction: "Break one dependency link in the cycle so the critical path can complete.",
        evidenceIds: gh.cycles[0]!.map((tid) => `task:${gh.projectId}/${tid}`),
        score: scoreOpportunity({ value: 90, feasibility: 95, urgency: 88, confidence: 100, risk: 10 }),
      });
    }
  }

  opportunities.sort((a, b) => b.score.composite - a.score.composite || a.id.localeCompare(b.id));
  const kept = opportunities.slice(0, maxItems);
  return {
    engine: "deterministic-predictive-v1",
    generatedAt: new Date(nowMs).toISOString(),
    opportunities: kept,
    goalHealth,
    metrics: {
      totalSignals: kept.length,
      criticalCount: kept.filter((o) => o.severity === "critical").length,
      warnCount: kept.filter((o) => o.severity === "warn").length,
      infoCount: kept.filter((o) => o.severity === "info").length,
      projectsWithCycles: goalHealth.filter((g) => g.cycles.length > 0).length,
      workflowCandidates: workflows.length,
    },
  };
}
