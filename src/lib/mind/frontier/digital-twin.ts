import type { AgentDefinition, ScheduleJob, Workspace } from "../types.ts";

export type TwinIntervention =
  | { kind: "pause_schedule"; scheduleId: string }
  | { kind: "enable_schedule"; scheduleId: string }
  | { kind: "reschedule_interval"; scheduleId: string; intervalMinutes: number }
  | { kind: "archive_agent"; agentId: string }
  | { kind: "reassign_schedule_agent"; scheduleId: string; agentId: string | null }
  | { kind: "change_agent_max_steps"; agentId: string; maxSteps: number }
  | { kind: "toggle_halt"; halted: boolean }
  | { kind: "set_daily_token_budget"; dailyTokenBudget: number }
  | { kind: "add_virtual_schedule"; id: string; name: string; agentId: string | null; intervalMinutes: number; overlapPolicy?: ScheduleJob["overlapPolicy"] };

export type TwinOptions = {
  now?: string;
  horizonHours?: number;
  maxEvents?: number;
  dailyTokenBudget?: number | null;
  interventions?: readonly TwinIntervention[];
};

export type TwinEvent = {
  at: string;
  minuteOffset: number;
  scheduleId: string;
  scheduleName: string;
  agentId: string | null;
  outcome: "simulated_run" | "blocked_halted" | "blocked_missing_agent" | "skipped_overlap" | "queued_backpressure";
  estimatedSteps: number;
  detail: string;
};

export type TwinProjection = {
  halted: boolean;
  horizonHours: number;
  simulatedRuns: number;
  blockedHalted: number;
  blockedMissingAgent: number;
  skippedOverlaps: number;
  queuedBackpressure: number;
  estimatedSteps: number;
  agentLoad: Array<{ agentId: string; agentName: string; runs: number; steps: number; maxStepsPerRun: number; utilizationScore: number }>;
  tokenProjection: {
    confidence: "observed" | "insufficient_data";
    sampleCount: number;
    avgTokensPerActualReceipt: number | null;
    projectedTokens: number | null;
    dailyBudget: number | null;
    budgetUtilizationPct: number | null;
  };
  riskScore: number;
  events: TwinEvent[];
};

export type DigitalTwinResult = {
  engine: "deterministic-discrete-twin-v1";
  mutatedLiveWorkspace: false;
  now: string;
  horizonHours: number;
  appliedInterventions: number;
  ignoredInterventions: string[];
  baseline: TwinProjection;
  counterfactual: TwinProjection;
  delta: {
    simulatedRuns: number;
    blockedMissingAgent: number;
    skippedOverlaps: number;
    queuedBackpressure: number;
    estimatedSteps: number;
    riskScore: number;
  };
};

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function estimateTokenRate(ws: Workspace): { confidence: "observed" | "insufficient_data"; sampleCount: number; avg: number | null } {
  const actuals = ws.usage.filter(
    (entry) =>
      entry.kind === "actual" &&
      typeof entry.promptTokens === "number" &&
      Number.isFinite(entry.promptTokens) &&
      typeof entry.completionTokens === "number" &&
      Number.isFinite(entry.completionTokens),
  );
  if (actuals.length < 3) return { confidence: "insufficient_data", sampleCount: actuals.length, avg: null };
  const total = actuals.reduce((sum, entry) => sum + (entry.promptTokens ?? 0) + (entry.completionTokens ?? 0), 0);
  return { confidence: "observed", sampleCount: actuals.length, avg: Math.round(total / actuals.length) };
}

function applyInterventions(ws: Workspace, interventions: readonly TwinIntervention[], defaultBudget: number | null): {
  halted: boolean;
  agents: AgentDefinition[];
  schedules: ScheduleJob[];
  dailyBudget: number | null;
  applied: number;
  ignored: string[];
} {
  let halted = ws.halted;
  let dailyBudget = defaultBudget;
  const agents = ws.agents.map((a) => ({ ...a, tools: [...a.tools] }));
  const schedules = ws.schedules.map((s) => ({ ...s }));
  let applied = 0;
  const ignored: string[] = [];

  for (const item of interventions) {
    if (item.kind === "toggle_halt") { halted = item.halted; applied++; continue; }
    if (item.kind === "set_daily_token_budget") {
      dailyBudget = Number.isFinite(item.dailyTokenBudget) && item.dailyTokenBudget >= 0 ? Math.floor(item.dailyTokenBudget) : null;
      applied++; continue;
    }
    if (item.kind === "add_virtual_schedule") {
      const interval = clampInt(item.intervalMinutes, 60, 1, 10_080);
      schedules.push({
        id: item.id, name: item.name, agentId: item.agentId, intervalMinutes: interval,
        nextRunAt: "", lastRunAt: null, enabled: true, lastError: "",
        overlapPolicy: item.overlapPolicy ?? "wait",
        timeZone: "UTC", clockHour: null, clockMinute: null, leaseWorker: null, leaseUntil: null, lastStatus: "",
      });
      applied++; continue;
    }
    if (item.kind === "archive_agent") {
      const target = agents.find((a) => a.id === item.agentId);
      if (!target) { ignored.push(`archive_agent:${item.agentId}`); continue; }
      target.archived = true; applied++; continue;
    }
    if (item.kind === "change_agent_max_steps") {
      const target = agents.find((a) => a.id === item.agentId);
      if (!target) { ignored.push(`change_agent_max_steps:${item.agentId}`); continue; }
      target.maxSteps = clampInt(item.maxSteps, target.maxSteps, 1, 50); applied++; continue;
    }
    const job = schedules.find((s) => s.id === item.scheduleId);
    if (!job) { ignored.push(`${item.kind}:${item.scheduleId}`); continue; }
    if (item.kind === "pause_schedule") job.enabled = false;
    else if (item.kind === "enable_schedule") job.enabled = true;
    else if (item.kind === "reschedule_interval") job.intervalMinutes = clampInt(item.intervalMinutes, job.intervalMinutes, 1, 10_080);
    else if (item.kind === "reassign_schedule_agent") job.agentId = item.agentId;
    applied++;
  }
  return { halted, agents, schedules, dailyBudget, applied, ignored };
}

function projectState(
  state: { halted: boolean; agents: AgentDefinition[]; schedules: ScheduleJob[]; dailyBudget: number | null },
  tokenRate: ReturnType<typeof estimateTokenRate>,
  nowMs: number,
  horizonHours: number,
  maxEvents: number,
): TwinProjection {
  const horizonMin = horizonHours * 60;
  const activeAgents = new Map(state.agents.filter((a) => !a.archived).map((a) => [a.id, a]));
  const events: TwinEvent[] = [];
  const loadMap = new Map<string, { runs: number; steps: number; maxStepsPerRun: number; name: string }>();
  const lastRunEndBySchedule = new Map<string, number>();

  let simulatedRuns = 0;
  let blockedHalted = 0;
  let blockedMissingAgent = 0;
  let skippedOverlaps = 0;
  let queuedBackpressure = 0;
  let estimatedSteps = 0;

  const firingPlan: Array<{ minuteOffset: number; job: ScheduleJob }> = [];
  for (const job of state.schedules) {
    if (!job.enabled) continue;
    const interval = clampInt(job.intervalMinutes, 60, 1, 10_080);
    const parsedNext = Date.parse(job.nextRunAt);
    let offset = Number.isFinite(parsedNext) ? Math.max(0, Math.round((parsedNext - nowMs) / 60_000)) : 0;
    let count = 0;
    while (offset <= horizonMin && count < 200) {
      firingPlan.push({ minuteOffset: offset, job });
      offset += interval;
      count++;
    }
  }
  firingPlan.sort((a, b) => a.minuteOffset - b.minuteOffset || a.job.id.localeCompare(b.job.id));

  for (const { minuteOffset, job } of firingPlan) {
    const at = new Date(nowMs + minuteOffset * 60_000).toISOString();
    const agent = job.agentId ? activeAgents.get(job.agentId) : null;
    const estSteps = agent ? clampInt(agent.maxSteps, 4, 1, 50) : 1;
    const estDurationMin = Math.max(2, estSteps * 2);

    let outcome: TwinEvent["outcome"] = "simulated_run";
    let detail = `Would run with ${estSteps} max steps.`;
    if (state.halted) {
      outcome = "blocked_halted"; blockedHalted++; detail = "Workspace halt blocks dispatch.";
    } else if (job.agentId && !agent) {
      outcome = "blocked_missing_agent"; blockedMissingAgent++; detail = `Assigned agent ${job.agentId} is missing or archived.`;
    } else {
      const prevEnd = lastRunEndBySchedule.get(job.id) ?? -1;
      if (minuteOffset < prevEnd) {
        if (job.overlapPolicy === "skip") {
          outcome = "skipped_overlap"; skippedOverlaps++; detail = "Previous simulated run still active; skipped by overlapPolicy=skip.";
        } else if (job.overlapPolicy === "wait" || !job.overlapPolicy) {
          outcome = "queued_backpressure"; queuedBackpressure++; detail = "Previous simulated run still active; queued under overlapPolicy=wait.";
        }
      }
      if (outcome === "simulated_run" || outcome === "queued_backpressure") {
        lastRunEndBySchedule.set(job.id, Math.max(prevEnd, minuteOffset) + estDurationMin);
        simulatedRuns++; estimatedSteps += estSteps;
        if (agent) {
          const cur = loadMap.get(agent.id) ?? { runs: 0, steps: 0, maxStepsPerRun: agent.maxSteps, name: agent.name };
          cur.runs++; cur.steps += estSteps; loadMap.set(agent.id, cur);
        }
      }
    }
    if (events.length < maxEvents) {
      events.push({ at, minuteOffset, scheduleId: job.id, scheduleName: job.name, agentId: job.agentId, outcome, estimatedSteps: estSteps, detail });
    }
  }

  const agentLoad = [...loadMap.entries()]
    .map(([agentId, row]) => ({
      agentId, agentName: row.name, runs: row.runs, steps: row.steps, maxStepsPerRun: row.maxStepsPerRun,
      utilizationScore: Math.min(100, Math.round((row.steps / Math.max(1, horizonHours * 12)) * 100)),
    }))
    .sort((a, b) => b.utilizationScore - a.utilizationScore || a.agentId.localeCompare(b.agentId));

  const projectedTokens = tokenRate.avg === null ? null : Math.round(tokenRate.avg * simulatedRuns);
  const dailyProjectedTokens = projectedTokens === null ? null : Math.round((projectedTokens / horizonHours) * 24);
  const budgetUtilizationPct =
    dailyProjectedTokens !== null && state.dailyBudget !== null && state.dailyBudget > 0
      ? Math.round((dailyProjectedTokens / state.dailyBudget) * 100)
      : null;

  const riskRaw =
    (blockedMissingAgent * 18) +
    (skippedOverlaps * 8) +
    (queuedBackpressure * 10) +
    (agentLoad.filter((a) => a.utilizationScore >= 80).length * 14) +
    (budgetUtilizationPct !== null && budgetUtilizationPct > 100 ? Math.min(30, Math.round((budgetUtilizationPct - 100) / 4)) : 0);

  return {
    halted: state.halted, horizonHours, simulatedRuns, blockedHalted, blockedMissingAgent, skippedOverlaps, queuedBackpressure, estimatedSteps, agentLoad,
    tokenProjection: {
      confidence: tokenRate.confidence, sampleCount: tokenRate.sampleCount, avgTokensPerActualReceipt: tokenRate.avg,
      projectedTokens, dailyBudget: state.dailyBudget, budgetUtilizationPct,
    },
    riskScore: Math.min(100, Math.max(0, riskRaw)),
    events,
  };
}

export function simulateWorkspaceTwin(ws: Workspace, options: TwinOptions = {}): DigitalTwinResult {
  const parsedNow = options.now ? Date.parse(options.now) : Date.now();
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const horizonHours = clampInt(options.horizonHours, 24, 1, 168);
  const maxEvents = clampInt(options.maxEvents, 80, 1, 300);
  const defaultBudget = typeof options.dailyTokenBudget === "number" && Number.isFinite(options.dailyTokenBudget) && options.dailyTokenBudget >= 0
    ? Math.floor(options.dailyTokenBudget) : null;
  const tokenRate = estimateTokenRate(ws);

  const baseline = projectState({ halted: ws.halted, agents: ws.agents, schedules: ws.schedules, dailyBudget: defaultBudget }, tokenRate, nowMs, horizonHours, maxEvents);
  const cfState = applyInterventions(ws, options.interventions ?? [], defaultBudget);
  const counterfactual = projectState(cfState, tokenRate, nowMs, horizonHours, maxEvents);

  return {
    engine: "deterministic-discrete-twin-v1",
    mutatedLiveWorkspace: false,
    now: new Date(nowMs).toISOString(),
    horizonHours,
    appliedInterventions: cfState.applied,
    ignoredInterventions: cfState.ignored,
    baseline,
    counterfactual,
    delta: {
      simulatedRuns: counterfactual.simulatedRuns - baseline.simulatedRuns,
      blockedMissingAgent: counterfactual.blockedMissingAgent - baseline.blockedMissingAgent,
      skippedOverlaps: counterfactual.skippedOverlaps - baseline.skippedOverlaps,
      queuedBackpressure: counterfactual.queuedBackpressure - baseline.queuedBackpressure,
      estimatedSteps: counterfactual.estimatedSteps - baseline.estimatedSteps,
      riskScore: counterfactual.riskScore - baseline.riskScore,
    },
  };
}
