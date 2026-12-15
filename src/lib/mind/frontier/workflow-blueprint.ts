import { FLEET_TOOLS, type FleetTool } from "../fleet.ts";
import { redactSecrets } from "../frontier-2031.ts";
import type { Workspace } from "../types.ts";
import { evaluateDecisionCouncil, type CouncilDecision } from "./decision-council.ts";
import { simulateWorkspaceTwin } from "./digital-twin.ts";

export type BlueprintStep = {
  id: string;
  title: string;
  tool: FleetTool;
  dependsOn: string[];
  consequential: boolean;
  reason: string;
};

export type WorkflowBlueprint = {
  engine: "deterministic-blueprint-v1";
  dryRunOnly: true;
  title: string;
  goal: string;
  intervalMinutes: number;
  tools: FleetTool[];
  requiresApproval: boolean;
  steps: BlueprintStep[];
  twinPreview: {
    horizonHours: number;
    baselineRisk: number;
    counterfactualRisk: number;
    queuedBackpressure: number;
    simulatedRuns: number;
  };
  council: CouncilDecision;
};

const REGISTERED = new Set<string>(FLEET_TOOLS);

const TOOL_RULES: Array<{ tool: FleetTool; pattern: RegExp; title: string; consequential: boolean; reason: string }> = [
  { tool: "list_projects", pattern: /\b(projects?|milestones?|roadmaps?|goals?)\b/i, title: "Inspect active projects", consequential: false, reason: "Grounds the workflow in current project state." },
  { tool: "list_chats", pattern: /\b(chats?|conversations?|threads?|history)\b/i, title: "Review relevant conversations", consequential: false, reason: "Pulls prior context before drafting or acting." },
  { tool: "search_notes", pattern: /\b(notes?|memor(?:y|ies)|knowledge|docs?|documents?)\b/i, title: "Search workspace memory and notes", consequential: false, reason: "Checks institutional memory for prior decisions." },
  { tool: "gmail_read", pattern: /\b(inbox|emails?|gmail|messages?|replies?)\b/i, title: "Read authorized mailbox threads", consequential: false, reason: "Reads incoming messages without sending." },
  { tool: "web_search", pattern: /\b(research|search|web|latest|compare|market|competitors?|news)\b/i, title: "Research external sources", consequential: false, reason: "Collects cited external evidence." },
  { tool: "browser", pattern: /\b(browse|website|page|dashboard|portal|scrape|screenshot)\b/i, title: "Inspect target web page", consequential: false, reason: "Reads a target page through approved browser tooling." },
  { tool: "model", pattern: /\b(analy[sz]e|summari[sz]e|draft|plan|synthesize|evaluate|score|brief|report)\b/i, title: "Synthesize structured output", consequential: false, reason: "Turns gathered evidence into a concise deliverable." },
  { tool: "delegate", pattern: /\b(delegate|team|multi-agent|specialists?|sub-agent|assign)\b/i, title: "Delegate scoped sub-task", consequential: false, reason: "Routes scoped work to a specialist agent." },
  { tool: "gmail_send", pattern: /\b(send|reply|email out|notify|outreach|dispatch mail)\b/i, title: "Prepare outbound email (approval required)", consequential: true, reason: "Outbound communication requires explicit owner approval." },
];

export function parseIntervalMinutes(goal: string): number {
  const lower = goal.toLowerCase();
  if (/\bevery\s+15\s*m|\bquarter[- ]hour\b/.test(lower)) return 15;
  if (/\bevery\s+30\s*m|\bhalf[- ]hour\b/.test(lower)) return 30;
  if (/\bhourly\b|\bevery\s+hour\b/.test(lower)) return 60;
  if (/\bweekly\b|\bevery\s+week\b/.test(lower)) return 10_080;
  if (/\bdaily\b|\bevery\s+day\b|\bmorning\b/.test(lower)) return 1_440;
  return 1_440;
}

export function generateWorkflowBlueprint(
  goalInput: string,
  ws: Workspace,
  options: { now?: string; intervalMinutes?: number; dailyTokenBudget?: number | null } = {},
): WorkflowBlueprint {
  const goal = redactSecrets(goalInput).replace(/\s+/g, " ").trim().slice(0, 600);
  const title = goal.length > 56 ? `${goal.slice(0, 53)}…` : (goal || "Untitled workflow");
  const rawInterval = options.intervalMinutes ?? parseIntervalMinutes(goal);
  const intervalMinutes = Number.isFinite(rawInterval) ? Math.min(10_080, Math.max(15, Math.floor(rawInterval))) : 1_440;

  const matched = TOOL_RULES.filter((rule) => REGISTERED.has(rule.tool) && rule.pattern.test(goal));
  const selected = matched.length ? matched : [
    TOOL_RULES.find((r) => r.tool === "search_notes")!,
    TOOL_RULES.find((r) => r.tool === "model")!,
  ];
  if (!selected.some((r) => r.tool === "model")) {
    const modelRule = TOOL_RULES.find((r) => r.tool === "model")!;
    const sendIdx = selected.findIndex((r) => r.consequential);
    if (sendIdx >= 0) selected.splice(sendIdx, 0, modelRule);
    else selected.push(modelRule);
  }

  const steps: BlueprintStep[] = [];
  for (let i = 0; i < selected.length; i++) {
    const rule = selected[i]!;
    steps.push({
      id: `step-${i + 1}`,
      title: rule.title,
      tool: rule.tool,
      dependsOn: i === 0 ? [] : [`step-${i}`],
      consequential: rule.consequential,
      reason: rule.reason,
    });
  }

  const requiresApproval = steps.some((s) => s.consequential);
  const twin = simulateWorkspaceTwin(ws, {
    now: options.now,
    horizonHours: 24,
    dailyTokenBudget: options.dailyTokenBudget ?? null,
    interventions: [{
      kind: "add_virtual_schedule",
      id: "virtual-blueprint-preview",
      name: title,
      agentId: ws.agents.find((a) => !a.archived)?.id ?? null,
      intervalMinutes,
      overlapPolicy: "wait",
    }],
  });

  const council = evaluateDecisionCouncil({
    title,
    description: `Dry-run blueprint with ${steps.length} registered tool step(s) (${steps.map((s) => s.tool).join(" -> ")}).`,
    category: requiresApproval ? "external-representation" : "workflow",
    reversible: !requiresApproval,
    hasTestsOrVerification: true,
    hasExternalDataRelease: requiresApproval,
    dailyTokenBudget: options.dailyTokenBudget ?? null,
    estimatedDailyTokens: twin.counterfactual.tokenProjection.projectedTokens,
  }, ws);

  return {
    engine: "deterministic-blueprint-v1",
    dryRunOnly: true,
    title,
    goal,
    intervalMinutes,
    tools: [...new Set(steps.map((s) => s.tool))],
    requiresApproval,
    steps,
    twinPreview: {
      horizonHours: twin.horizonHours,
      baselineRisk: twin.baseline.riskScore,
      counterfactualRisk: twin.counterfactual.riskScore,
      queuedBackpressure: twin.counterfactual.queuedBackpressure,
      simulatedRuns: twin.counterfactual.simulatedRuns,
    },
    council,
  };
}
