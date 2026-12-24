import { runLocalPlan, type LocalTool } from "./local-tools.ts";
import { clockZone, nextClock, zoneIsValid } from "./schedule-clock.ts";
import { scheduleOccurrences, type ScheduleTiming, type MissedSchedulePolicy } from "./schedule-policy.ts";
import { normalizeBotModel } from "./bot-model.ts";
import { normalizeBotKnowledge } from "./bot-model.ts";
import type { ModelTier } from "./model-tiers.ts";
import type { Workspace } from "./types.ts";
import {
  AgentDefinitionSchema,
  AgentRunEvidenceSchema,
  AgentTaskRecordSchema,
  AgentTaskRequestSchema,
  ExternalOperationEvidenceSchema,
  ExternalOperationReconciliationSchema,
  FleetStepResultSchema,
  FleetToolCallSchema,
  FLEET_TOOL_IDS,
  MAX_AGENT_CONCURRENT_RUNS,
  MAX_AGENT_DELEGATED_CHILDREN,
  MAX_AGENT_MODEL_CALLS,
  MAX_AGENT_PLAN_STEPS,
  RunApprovalSchema,
  RunCompletionSchema,
  RunVerificationSchema,
} from "./fleet-contracts.ts";

export const FLEET_TOOLS = FLEET_TOOL_IDS;

export type FleetTool = (typeof FLEET_TOOLS)[number];

export type RunState =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_external"
  | "paused"
  | "completed"
  | "failed"
  | "canceled"
  | "cancel_requested";

export type AgentDefinition = {
  id: string;
  /** Stable template origin, independent of the editable name. */
  templateId?: string;
  name: string;
  description: string;
  role: string;
  instructions: string;
  version: number;
  tools: FleetTool[];
  projectId: string | null;
  memory: "off" | "on";
  maxSteps: number;
  maxConcurrentRuns: number;
  maxDelegatedChildren: number;
  maxModelCalls: number;
  approval: "ask" | "automatic";
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  chatProvider?: string | null;
  chatTier?: ModelTier | null;
  knowledge?: string;
  knowledgeDocumentIds?: string[];
  telegramUsername?: string;
};

export type DeploymentRecord = {
  id: string;
  agentId: string;
  agentVersion: number;
  target: "local-worker" | "hosted-worker";
  state: "local-ready" | "external-required";
  workerId: string | null;
  heartbeatAt: string | null;
  error: string;
};

export type RunStepResult = {
  stepId: string;
  tool: FleetTool;
  output: string;
  at: string;
  recordIds?: string[];
};

export type RunDefinition = Pick<AgentDefinition, "version" | "tools" | "projectId" | "memory" | "approval" | "maxSteps" | "maxDelegatedChildren" | "maxModelCalls">;
export type RunCompletion = { execution: "finished" | "budget_exhausted" | "no_results"; objective: "unverified"; evidence: string[] };
export type AgentRun = {
  id: string;
  agentId: string;
  parentId: string | null;
  depth: number;
  goal: string;
  state: RunState;
  step: number;
  maxSteps: number;
  workerId: string | null;
  leaseUntil: string | null;
  approvedActions: string[];
  /** Legacy approvedActions are never authority. New grants bind this exact request. */
  pendingApproval?: RunApproval;
  approvalHistory?: RunApproval[];
  configuration?: RunConfiguration;
  stepResults?: FleetStepResult[];
  verification?: { state: "unverified" | "verified" | "not_met"; detail: string };
  externalOperation?: { id: string; stepId: string; state: "dispatching" | "succeeded" | "failed" | "unknown" | "not_sent" | "reconciled_not_sent" | "reconciled_dispatched"; startedAt: string; finishedAt?: string; reconciliation?: { disposition: "confirmed_not_sent" | "confirmed_dispatched_no_result"; at: string } };
  delegationScope?: { tools: FleetTool[]; projectId: string | null; memory: "on" | "off" };
  plan: PlanStep[];
  definition?: RunDefinition;
  completion?: RunCompletion;
  executionRuntime?: "browser-local" | "scheduled-local" | "server-local";
  executionTarget?: "browser" | "local-worker" | "hosted-worker";
  persistent?: {
    enabled: true; startedAt: string; deadlineAt: string; checkInMinutes: 15 | 30 | 60; nextCheckInAt: string;
    maxModelCalls: number; modelCallsUsed: number; freeOnly: true; lastCheckpointAt: string;
    pauseReason?: "owner_check_in" | "duration_limit" | "model_call_limit";
  };
  stopDispatchOutcome?: "not_dispatched" | "outcome_unknown" | "confirmed_result";
  cancellation?: { requestedAt: string; acknowledgedAt: string | null; scope: "local-worker" };
  result: string;
  error: string;
  createdAt: string;
  updatedAt: string;
  approvals?: LegacyRunApproval[];
  agentVersion?: number;
  planVersion?: number;
  chatId?: string;
  scheduleId?: string;
  scheduledAt?: string;
  execution?: { provider: string | null; tier: ModelTier | null; instructions: string; knowledge: string; projectId: string | null; memory: "on" | "off" };
  delegations?: { agentId: string; goal: string; allowedTools: FleetTool[]; maxSteps: number }[];
  modelOperation?: {
    id: string;
    state: "claimed" | "uncertain" | "completed" | "reconciled_not_sent" | "reconciled_dispatched";
    provider: string;
    model?: string;
    approvalId?: string;
    /** Persisted persistent-run accounting already includes this unresolved or reconciled dispatch. */
    budgetCounted?: boolean;
    reconciliation?: { disposition: "confirmed_not_sent" | "confirmed_dispatched_no_result"; at: string };
  };
};

export type RunConfiguration = Pick<AgentDefinition, "version" | "instructions" | "tools" | "projectId" | "memory" | "approval" | "chatProvider" | "chatTier" | "knowledge" | "knowledgeDocumentIds" | "maxDelegatedChildren" | "maxModelCalls">;
export type RunApproval = {
  id: string;
  tool: FleetTool;
  stepId: string;
  binding: string;
  destination: string;
  requestedAt: string;
  expiresAt: string;
  state: "requested" | "granted" | "consumed" | "expired" | "revoked" | "superseded";
  updatedAt: string;
  batchId?: string;
};

/** Historical approvals remain readable but cannot authorize dispatch. */
type LegacyRunApproval = {
  stepId: string;
  expiresAt: string;
  action: FleetTool;
  fingerprint: string;
  approvedAt: string;
  consumedAt?: string;
};

export type ScheduleOccurrence = {
  destinationChatId?: string;
  id: string;
  dueAt: string;
  runId?: string;
  state: RunState | "skipped";
  updatedAt: string;
  detail: string;
  missedCount?: number;
  deliveredAt?: string;
  deliveryError?: string;
};
export type FleetStepResult = {
  output?: string;
  recordIds?: string[];
  id: string;
  stepId: string;
  tool: FleetTool;
  at: string;
  status: "success" | "empty";
  text: string;
  originalLength: number;
  truncated: boolean;
  sources: { id: string; title: string; url: string; excerpt?: string }[];
  receipt?: { provider?: string; model?: string; accountId?: string; operationId?: string };
};
export const RUN_APPROVAL_TTL_MS = 5 * 60_000;
export const RUN_EVIDENCE_MAX_CHARS = 20_000;

export type RunEvent = {
  id: string;
  runId: string;
  at: string;
  kind: string;
  detail: string;
};

export type ProviderConnection = {
  id: string;
  provider: "grok" | "openai" | "anthropic" | "gemini" | "openrouter" | "ollama";
  label: string;
  secretStored: false;
  status: "unconfigured" | "server-configured";
};

export type MailboxAccount = {
  id: string;
  label: string;
  address: string;
  status: "not_connected";
};

export type ScheduleJob = {
  id: string;
  name: string;
  agentId: string | null;
  intervalMinutes: number;
  nextRunAt: string;
  lastRunAt: string | null;
  chatId?: string;
  instruction?: string;
  lastAttemptAt?: string;
  lastQueuedRunId?: string;
  overlapPolicy?: "wait" | "queue" | "skip" | "parallel";
  maxParallel?: number;
  occurrences?: ScheduleOccurrence[];
  enabled: boolean;
  /** Compatibility display status; a later terminal result must not erase admission backpressure. */
  lastError: string;
  /** Undefined on legacy records whose error origin was not recorded. */
  lastAdmissionError?: string;
  lastExecutionError?: string;
  timeZone: string;
  clockHour: number | null;
  clockMinute: number | null;
  leaseWorker: string | null;
  leaseUntil: string | null;
  lastStatus: "" | "ran" | "failed";
  timing?: ScheduleTiming;
  missedPolicy?: MissedSchedulePolicy;
  missedOccurrences?: number;
  recoveryPending?: boolean;
  recoveryApprovalFor?: string;
  executionEnvironment?: "device";
  lastVerification?: "unverified" | "verified" | "not_met";
  resultDelivery?: "runs" | "conversation";
  approvedCatchUpFor?: string;
  executionTarget?: "browser" | "local-worker" | "hosted-worker";
  workerHeartbeatAt?: string;
  workerId?: string;
  missedCount?: number;
  skippedCount?: number;
};

export type PlanNeed = "none" | "search" | "browser" | "gmail" | "model";

export type PlanStep = {
  id: string;
  title: string;
  tool: FleetTool;
  dependsOn: string[];
  need: PlanNeed;
  input?: { url?: string; accountId?: string; connectionVersion?: string; recipients?: string[]; subject?: string; body?: string };
  selection?: "goal" | "template";
  inputFrom?: { stepId: string; field: "output" | "recordIds" };
};

export type FleetPin = { id: string; kind: "project" | "agent" | "chat" | "file"; ref: string };

export type BrowserSessionRecord = {
  id: string;
  runId: string | null;
  url: string;
  title: string;
  status: "open" | "failed" | "closed";
  lastAction: string;
  excerpt: string;
  excerptTruncated?: boolean;
  evidenceId?: string;
  updatedAt: string;
};

export type FleetShape = {
  agents: AgentDefinition[];
  deployments: DeploymentRecord[];
  runs: AgentRun[];
  runEvents: RunEvent[];
  connections: ProviderConnection[];
  mailboxes: MailboxAccount[];
  schedules: ScheduleJob[];
  pins: FleetPin[];
  browserSessions: BrowserSessionRecord[];
};

const LOCAL = new Set<FleetTool>(["list_projects", "list_chats", "search_notes"]);
const TERMINAL = new Set<RunState>(["completed", "failed", "canceled"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HTTP = /^https?:\/\/\S+$/i;
const PIN_KINDS = new Set(["project", "agent", "chat", "file"]);
export const PLAN_MAX_CHILDREN = MAX_AGENT_DELEGATED_CHILDREN;

function maxDelegatedChildrenForRun(run: AgentRun): number {
  const limits = [run.configuration?.maxDelegatedChildren, run.definition?.maxDelegatedChildren]
    .filter((limit): limit is number => typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 1 && limit <= PLAN_MAX_CHILDREN);
  return limits.length ? Math.min(...limits) : PLAN_MAX_CHILDREN;
}

/** The strictest live, pinned, or persistent-run limit wins. */
export function maxModelCallsForRun(run: AgentRun, agentLimit?: number): number {
  const limits = [run.configuration?.maxModelCalls, run.definition?.maxModelCalls, run.persistent?.maxModelCalls, agentLimit]
    .filter((limit): limit is number => typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 0 && limit <= MAX_AGENT_MODEL_CALLS);
  return limits.length ? Math.min(...limits) : MAX_AGENT_MODEL_CALLS;
}

/** Confirmed receipts, persistent checkpoints, and unresolved durable claims reserve run slots. */
export function modelCallsUsedForRun(run: AgentRun): number {
  const receiptCount = run.stepResults?.filter((result) => result.tool === "model").length ?? 0;
  const persistedCount = run.persistent?.modelCallsUsed;
  const accountedCount = Math.max(receiptCount, typeof persistedCount === "number" && Number.isSafeInteger(persistedCount) && persistedCount >= 0 ? persistedCount : 0);
  const modelExternal = run.externalOperation && run.externalOperation.stepId === run.plan[run.step]?.id && run.plan[run.step]?.tool === "model"
    && (run.externalOperation.state === "dispatching" || run.externalOperation.state === "unknown");
  const reservesSlot = run.modelOperation && (run.modelOperation.state === "claimed" || run.modelOperation.state === "uncertain" || run.modelOperation.state === "reconciled_dispatched");
  const claimAlreadyCheckpointed = !!run.persistent && run.modelOperation?.budgetCounted === true && accountedCount > receiptCount;
  return accountedCount + ((reservesSlot || modelExternal) && !claimAlreadyCheckpointed ? 1 : 0);
}

function needOf(tool: FleetTool): PlanNeed {
  if (tool === "web_search") return "search";
  if (tool === "browser") return "browser";
  if (tool === "gmail_read" || tool === "gmail_send") return "gmail";
  if (tool === "model") return "model";
  return "none";
}

const GOAL_TOOL_INTENTS: Record<FleetTool, RegExp> = {
    list_projects: /\b(?:list|show|find|inspect|review)\s+(?:(?:my|all|saved|available|the)\s+)*(?:projects?|project list)\b/i,
    list_chats: /\b(?:list|show|find|inspect|review)\s+(?:(?:my|all|saved|available|the)\s+)*(?:chats?|conversations?)\b/i,
    search_notes: /\b(?:search|find|read|show|review)\s+(?:(?:my|all|saved|relevant|the)\s+)*(?:notes?|memories|memory)\b/i,
    web_search: /\b(?:search\s+(?:the\s+)?(?:web|internet)|research|find\s+(?:online\s+)?sources)\b/i,
    browser: /https?:\/\/\S+|\b(?:open|read|browse|inspect)\s+(?:the\s+)?(?:page|website|url)\b/i,
    gmail_read: /\b(?:read|find|search|list|show)\s+(?:(?:my|all|the|unread)\s+)*(?:emails?|inbox|mailbox)\b/i,
    gmail_send: /\b(?:send|reply|forward)\s+(?:(?:an?|the)\s+)*(?:emails?|mail|message|note)\b/i,
    model: /\b(?:summari[sz]e|reason|think|analy[sz]e|draft)\b/i,
    delegate: /\b(?:delegate|split\s+(?:the\s+)?work)\b/i,
};
function explicitGoalTools(goal: string): FleetTool[] {
  return FLEET_TOOLS.filter((tool) => GOAL_TOOL_INTENTS[tool].test(goal));
}

export function buildTaskPlan(goal: string, tools: FleetTool[]): PlanStep[] {
  const title = goal.trim().slice(0, 160);
  const requested = explicitGoalTools(goal);
  const selected = requested.length ? tools.filter(tool => requested.includes(tool)) : tools;
  return selected.map((tool, index) => ({
    id: `step-${index + 1}`,
    title,
    tool,
    dependsOn: index === 0 ? [] : [`step-${index}`],
    need: needOf(tool),
    selection: requested.length ? "goal" as const : "template" as const,
  }));
}

/** Independent pieces of one goal, bounded by the agent's configured child-run fan-out. */
export function delegationGoals(goal: string, maxChildren = PLAN_MAX_CHILDREN): string[] {
  const limit = Number.isSafeInteger(maxChildren) && maxChildren >= 1
    ? Math.min(PLAN_MAX_CHILDREN, maxChildren)
    : PLAN_MAX_CHILDREN;
  const parts = goal.split(/\s+and\s+/i).map((part) => part.trim()).filter(Boolean);
  const goals = parts.length > limit
    ? [...parts.slice(0, limit - 1), parts.slice(limit - 1).join(" and ")]
    : parts;
  return goals.length > 0 ? goals : [goal.trim().slice(0, 2000)];
}

const NEXT_STATE: Record<RunState, readonly RunState[]> = {
  queued: ["running", "paused", "canceled", "failed"],
  running: ["queued", "waiting_approval", "waiting_external", "paused", "completed", "failed", "canceled"],
  waiting_approval: ["queued", "paused", "canceled", "failed"],
  waiting_external: ["queued", "paused", "canceled", "failed"],
  paused: ["queued", "canceled"],
  completed: [],
  failed: [],
  canceled: [],
  cancel_requested: ["canceled", "failed"],
};

export function canTransition(from: RunState, to: RunState): boolean {
  return NEXT_STATE[from].includes(to);
}

export function toolCatalog(): { id: FleetTool; name: string; available: boolean; reason: string }[] {
  return [
    { id: "list_projects", name: "List projects", available: true, reason: "Reads projects already stored in this browser." },
    { id: "list_chats", name: "List chats", available: true, reason: "Reads chats already stored in this browser." },
    { id: "search_notes", name: "Search notes", available: true, reason: "Reads notes already stored in this browser." },
    { id: "web_search", name: "Web search", available: false, reason: "This worker does not search the web. Research uses the server search provider. Nothing is searched from this tool." },
    { id: "browser", name: "Browser", available: false, reason: "The worker does not open a page unless a driver is attached and the action is approved." },
    { id: "gmail_read", name: "Gmail read", available: false, reason: "This worker does not use a saved Gmail authorization. Nothing is read from this tool." },
    { id: "gmail_send", name: "Gmail send", available: false, reason: "This worker does not use a saved Gmail authorization. A send still asks first. Nothing is sent from this tool." },
    { id: "model", name: "Model", available: false, reason: "This worker does not call a model." },
    { id: "delegate", name: "Delegate", available: true, reason: "Creates up to the bot's configured child-run limit (at most two), one level deep. It does not call a model." },
  ];
}

export const AGENT_TEMPLATES: (Omit<AgentDefinition, "id" | "createdAt" | "updatedAt" | "version" | "archived" | "projectId"> & { templateId: string })[] = [
  { templateId: "builtin:personal-assistant", name: "Personal assistant", description: "Reads projects, chats, and notes on this device.", role: "assistant", instructions: "Use only the granted local reads.", tools: ["list_projects", "list_chats", "search_notes"], memory: "off", maxSteps: 6, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "automatic" },
  { templateId: "builtin:research", name: "Research", description: "Searches notes, then a configured search provider. It does not invent citations.", role: "research", instructions: "Stop when search is not configured.", tools: ["search_notes", "web_search"], memory: "off", maxSteps: 4, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "ask" },
  { templateId: "builtin:browser-operator", name: "Browser operator", description: "Opens one approved http(s) page when a browser driver is attached.", role: "browser", instructions: "Do not browse without approval.", tools: ["browser"], memory: "off", maxSteps: 2, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "ask" },
  { templateId: "builtin:coding", name: "Coding", description: "Lists projects on this device. It does not edit the repository.", role: "coding", instructions: "Do not claim a code change.", tools: ["list_projects"], memory: "off", maxSteps: 2, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "automatic" },
  { templateId: "builtin:email", name: "Email", description: "Reads or sends mail only after a mailbox is connected and a send is approved.", role: "email", instructions: "Never send without approval.", tools: ["gmail_read", "gmail_send"], memory: "off", maxSteps: 3, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "ask" },
  { templateId: "builtin:project-manager", name: "Project manager", description: "Lists work, then delegates one level to the same agent without repeating delegation.", role: "manager", instructions: "Delegate once.", tools: ["list_projects", "delegate"], memory: "off", maxSteps: 4, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "automatic" },
  { templateId: "builtin:documents", name: "Documents", description: "Searches notes on this device.", role: "documents", instructions: "Stay inside notes.", tools: ["search_notes"], memory: "off", maxSteps: 2, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "automatic" },
  { templateId: "builtin:data-analysis", name: "Data analysis", description: "Searches notes. It does not invent charts or totals.", role: "data", instructions: "Report only note text.", tools: ["search_notes"], memory: "off", maxSteps: 2, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "automatic" },
  { templateId: "builtin:knowledge", name: "Knowledge", description: "Lists projects and searches notes the owner already saved.", role: "knowledge", instructions: "Do not search the web.", tools: ["list_projects", "search_notes"], memory: "on", maxSteps: 4, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "automatic" },
  { templateId: "builtin:content", name: "Content", description: "Searches notes for source material. It does not generate images or video.", role: "content", instructions: "Do not call a media API.", tools: ["search_notes"], memory: "off", maxSteps: 2, maxConcurrentRuns: 1, maxDelegatedChildren: PLAN_MAX_CHILDREN, maxModelCalls: MAX_AGENT_MODEL_CALLS, approval: "automatic" },
];

function stamp(now?: string) {
  return now ?? new Date().toISOString();
}

function nid(prefix: string) {
  const cryptoRef = globalThis.crypto;
  const body = cryptoRef?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${body}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function configurationOf(agent: AgentDefinition): RunConfiguration {
  return {
    version: agent.version, instructions: agent.instructions, tools: [...agent.tools],
    projectId: agent.projectId, memory: agent.memory, approval: agent.approval,
    maxDelegatedChildren: agent.maxDelegatedChildren, maxModelCalls: agent.maxModelCalls,
    chatProvider: agent.chatProvider ?? null, chatTier: agent.chatTier ?? null,
    knowledge: agent.knowledge ?? "",
    knowledgeDocumentIds: [...(agent.knowledgeDocumentIds ?? [])].sort(),
  };
}

function readConfiguration(value: unknown): RunConfiguration | undefined {
  if (!isRecord(value) || typeof value.version !== "number") return undefined;
  return {
    version: value.version,
    instructions: typeof value.instructions === "string" ? value.instructions.slice(0, 2000) : "",
    tools: toolList(value.tools), projectId: typeof value.projectId === "string" ? value.projectId : null,
    memory: value.memory === "on" ? "on" : "off", approval: value.approval === "ask" ? "ask" : "automatic",
    maxDelegatedChildren: typeof value.maxDelegatedChildren === "number" && Number.isSafeInteger(value.maxDelegatedChildren)
      && value.maxDelegatedChildren >= 1 && value.maxDelegatedChildren <= PLAN_MAX_CHILDREN ? value.maxDelegatedChildren : PLAN_MAX_CHILDREN,
    maxModelCalls: typeof value.maxModelCalls === "number" && Number.isSafeInteger(value.maxModelCalls)
      && value.maxModelCalls >= 0 && value.maxModelCalls <= MAX_AGENT_MODEL_CALLS ? value.maxModelCalls : MAX_AGENT_MODEL_CALLS,
    ...normalizeBotModel(value), knowledge: normalizeBotKnowledge(value.knowledge).knowledge,
    knowledgeDocumentIds: Array.isArray(value.knowledgeDocumentIds) ? [...new Set(value.knowledgeDocumentIds.filter((id): id is string => typeof id === "string" && id.length <= 200))].slice(0, 100).sort() : [],
  };
}

function readDelegations(value: unknown): NonNullable<AgentRun["delegations"]> {
  if (!Array.isArray(value) || value.length > PLAN_MAX_CHILDREN) return [];
  const assignments: NonNullable<AgentRun["delegations"]> = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.agentId !== "string" || !item.agentId.trim() || item.agentId.length > 200
      || typeof item.goal !== "string" || !item.goal.trim() || item.goal.length > 2_000
      || !Array.isArray(item.allowedTools) || item.allowedTools.length > 12
      || item.allowedTools.some((tool) => typeof tool !== "string" || !FLEET_TOOLS.includes(tool as FleetTool))
      || new Set(item.allowedTools).size !== item.allowedTools.length
      || typeof item.maxSteps !== "number" || !Number.isSafeInteger(item.maxSteps) || item.maxSteps < 1 || item.maxSteps > 20) return [];
    assignments.push({
      agentId: item.agentId,
      goal: item.goal,
      allowedTools: item.allowedTools as FleetTool[],
      maxSteps: item.maxSteps,
    });
  }
  return assignments;
}

function readApproval(value: unknown): RunApproval | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.tool !== "string" || !FLEET_TOOLS.includes(value.tool as FleetTool)
    || typeof value.stepId !== "string" || typeof value.binding !== "string" || typeof value.requestedAt !== "string" || typeof value.expiresAt !== "string") return undefined;
  const candidate = {
    id: value.id, tool: value.tool as FleetTool, stepId: value.stepId, binding: value.binding,
    destination: typeof value.destination === "string" ? value.destination.slice(0, 2000) : "",
    requestedAt: value.requestedAt, expiresAt: value.expiresAt,
    state: ["granted", "consumed", "expired", "revoked", "superseded"].includes(String(value.state)) ? value.state : "requested",
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : value.requestedAt,
    ...(typeof value.batchId === "string" ? { batchId: value.batchId } : {}),
  };
  const parsed = RunApprovalSchema.safeParse(candidate);
  return parsed.success ? parsed.data as RunApproval : undefined;
}

function readStepResults(value: unknown): FleetStepResult[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): FleetStepResult[] => {
    const parsed = FleetStepResultSchema.safeParse(item);
    return parsed.success ? [parsed.data as FleetStepResult] : [];
  });
}

/** Keep evidence only when one strict receipt names the unique planned operation for this run. */
function bindStepResultsToPlan(runId: string, plan: PlanStep[], value: unknown): FleetStepResult[] {
  if (!Array.isArray(value)) return [];

  // Count raw step claims before schema filtering so a malformed duplicate cannot
  // leave a second, superficially valid receipt available for dependency checks.
  const resultCounts = new Map<string, number>();
  const identityCounts = new Map<string, number>();
  for (const item of value) {
    if (!isRecord(item)) continue;
    if (typeof item.stepId === "string") resultCounts.set(item.stepId, (resultCounts.get(item.stepId) ?? 0) + 1);
    if (typeof item.id === "string") identityCounts.set(item.id, (identityCounts.get(item.id) ?? 0) + 1);
  }
  const planCounts = new Map<string, number>();
  for (const step of plan) planCounts.set(step.id, (planCounts.get(step.id) ?? 0) + 1);
  const steps = new Map(plan.map((step) => [step.id, step]));

  return readStepResults(value).filter((result) => {
    const step = steps.get(result.stepId);
    return !!step && planCounts.get(result.stepId) === 1 && resultCounts.get(result.stepId) === 1
      && identityCounts.get(result.id) === 1 && result.tool === step.tool && result.id === `${runId}:${result.stepId}`;
  });
}

function hasCompletePlanEvidence(run: AgentRun): boolean {
  const results = run.stepResults ?? [];
  if (!run.plan.length || results.length !== run.plan.length) return false;
  const planCounts = new Map<string, number>();
  for (const step of run.plan) planCounts.set(step.id, (planCounts.get(step.id) ?? 0) + 1);
  const byStep = new Map<string, FleetStepResult>();
  for (const result of results) {
    if (byStep.has(result.stepId)) return false;
    byStep.set(result.stepId, result);
  }
  return run.plan.every((step) => {
    const result = byStep.get(step.id);
    return planCounts.get(step.id) === 1 && !!result && result.tool === step.tool
      && result.id === `${run.id}:${step.id}`;
  });
}

function readVerification(value: unknown): AgentRun["verification"] {
  if (!isRecord(value)) return undefined;
  const parsed = RunVerificationSchema.safeParse({
    state: value.state === "verified" ? "verified" : value.state === "not_met" ? "not_met" : "unverified",
    detail: typeof value.detail === "string" ? value.detail.slice(0, 500) : "",
  });
  return parsed.success ? parsed.data : undefined;
}

function readExternalOperation(value: unknown): AgentRun["externalOperation"] {
  if (value == null) return undefined;
  const record = isRecord(value) ? value : {};
  const id = typeof record.id === "string" ? record.id.slice(0, 200) : "";
  const stepId = typeof record.stepId === "string" ? record.stepId.slice(0, 40) : "";
  const startedAt = typeof record.startedAt === "string" ? record.startedAt.slice(0, 80) : "";
  const knownStates = ["dispatching", "succeeded", "failed", "unknown", "not_sent", "reconciled_not_sent", "reconciled_dispatched"] as const;
  const knownState = knownStates.includes(record.state as typeof knownStates[number]);
  const identityValid = typeof record.id === "string" && !!record.id.trim() && record.id.length <= 200
    && typeof record.stepId === "string" && !!record.stepId.trim() && record.stepId.length <= 40;
  let state = knownState && identityValid && !!startedAt ? record.state as typeof knownStates[number] : "unknown";
  const parsedReconciliation = ExternalOperationReconciliationSchema.safeParse(record.reconciliation);
  const validReconciliation = parsedReconciliation.success ? parsedReconciliation.data : undefined;
  if (state === "reconciled_not_sent" && validReconciliation?.disposition !== "confirmed_not_sent"
    || state === "reconciled_dispatched" && validReconciliation?.disposition !== "confirmed_dispatched_no_result") state = "unknown";
  const reconciliation = state === "reconciled_not_sent" && validReconciliation?.disposition === "confirmed_not_sent"
    || state === "reconciled_dispatched" && validReconciliation?.disposition === "confirmed_dispatched_no_result" ? validReconciliation : undefined;
  const parsed = ExternalOperationEvidenceSchema.safeParse({
    id, stepId, state,
    startedAt,
    ...(typeof record.finishedAt === "string" ? { finishedAt: record.finishedAt.slice(0, 80) } : {}),
    ...(reconciliation ? { reconciliation } : {}),
  });
  return parsed.success ? parsed.data : { id, stepId, state: "unknown", startedAt };
}

function readModelOperation(value: unknown): AgentRun["modelOperation"] {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim() || value.id.length > 240
    || typeof value.provider !== "string" || !value.provider.trim() || value.provider.length > 120) return undefined;
  const known = ["claimed", "uncertain", "completed", "reconciled_not_sent", "reconciled_dispatched"] as const;
  let state = known.includes(value.state as typeof known[number]) ? value.state as typeof known[number] : "uncertain";
  const parsedReconciliation = ExternalOperationReconciliationSchema.safeParse(value.reconciliation);
  const validReconciliation = parsedReconciliation.success ? parsedReconciliation.data : undefined;
  if (state === "reconciled_not_sent" && validReconciliation?.disposition !== "confirmed_not_sent"
    || state === "reconciled_dispatched" && validReconciliation?.disposition !== "confirmed_dispatched_no_result") state = "uncertain";
  const reconciliation = (state === "reconciled_not_sent" && validReconciliation?.disposition === "confirmed_not_sent"
    || state === "reconciled_dispatched" && validReconciliation?.disposition === "confirmed_dispatched_no_result") ? validReconciliation : undefined;
  return {
    id: value.id, provider: value.provider, state,
    ...(typeof value.model === "string" && value.model.length <= 120 ? { model: value.model } : {}),
    ...(typeof value.approvalId === "string" && value.approvalId.length <= 200 ? { approvalId: value.approvalId } : {}),
    ...(value.budgetCounted === true ? { budgetCounted: true } : {}),
    ...(reconciliation ? { reconciliation } : {}),
  };
}

function readAgentRunEvidence(runId: string, row: Record<string, unknown>, plan: PlanStep[]) {
  const verification = readVerification(row.verification);
  const completion = readCompletion(row.completion);
  const externalOperation = readExternalOperation(row.externalOperation);
  const candidate = {
    version: 1 as const,
    runId,
    stepResults: bindStepResultsToPlan(runId, plan, row.stepResults),
    ...(verification ? { verification } : {}),
    ...(completion ? { completion } : {}),
    ...(externalOperation ? { externalOperation } : {}),
  };
  const parsed = AgentRunEvidenceSchema.safeParse(candidate);
  return parsed.success ? parsed.data : { version: 1 as const, runId, stepResults: [] };
}

function toolList(value: unknown): FleetTool[] {
  if (!Array.isArray(value)) return [];
  const tools: FleetTool[] = [];
  for (const item of value) {
    if (typeof item === "string" && (FLEET_TOOLS as readonly string[]).includes(item) && !tools.includes(item as FleetTool)) {
      tools.push(item as FleetTool);
    }
  }
  return tools.slice(0, 12);
}

export function emptyFleet(): FleetShape {
  return {
    agents: [],
    deployments: [],
    runs: [],
    runEvents: [],
    connections: [],
    mailboxes: [],
    schedules: [],
    pins: [],
    browserSessions: [],
  };
}

export function readFleet(input: unknown): FleetShape {
  const fleet = emptyFleet();
  if (!isRecord(input)) return fleet;
  if (Array.isArray(input.agents)) {
    for (const row of input.agents) {
      if (!isRecord(row) || typeof row.id !== "string" || typeof row.name !== "string" || !row.name.trim()) continue;
      const candidate = {
        ...(typeof row.templateId === "string" && AGENT_TEMPLATES.some(template => template.templateId === row.templateId) ? { templateId: row.templateId } : {}),
        id: row.id,
        name: row.name.slice(0, 80),
        description: typeof row.description === "string" ? row.description.slice(0, 400) : "",
        role: typeof row.role === "string" && row.role.trim() ? row.role.slice(0, 40) : "agent",
        instructions: typeof row.instructions === "string" ? row.instructions.slice(0, 2000) : "",
        version: typeof row.version === "number" && Number.isSafeInteger(row.version) && row.version >= 1 ? Math.min(1_000_000, row.version) : 1,
        tools: toolList(row.tools),
        projectId: typeof row.projectId === "string" && row.projectId.trim() ? row.projectId.slice(0, 160) : null,
        memory: row.memory === "on" ? "on" : "off",
        maxSteps: typeof row.maxSteps === "number" && Number.isFinite(row.maxSteps) ? Math.min(20, Math.max(1, Math.floor(row.maxSteps))) : 4,
        maxConcurrentRuns: typeof row.maxConcurrentRuns === "number" && Number.isSafeInteger(row.maxConcurrentRuns)
          && row.maxConcurrentRuns >= 1 && row.maxConcurrentRuns <= MAX_AGENT_CONCURRENT_RUNS ? row.maxConcurrentRuns : 1,
        maxDelegatedChildren: typeof row.maxDelegatedChildren === "number" && Number.isSafeInteger(row.maxDelegatedChildren)
          && row.maxDelegatedChildren >= 1 && row.maxDelegatedChildren <= PLAN_MAX_CHILDREN ? row.maxDelegatedChildren : PLAN_MAX_CHILDREN,
        maxModelCalls: typeof row.maxModelCalls === "number" && Number.isSafeInteger(row.maxModelCalls)
          && row.maxModelCalls >= 0 && row.maxModelCalls <= MAX_AGENT_MODEL_CALLS ? row.maxModelCalls : MAX_AGENT_MODEL_CALLS,
        approval: row.approval === "ask" ? "ask" : "automatic",
        archived: row.archived === true,
        createdAt: typeof row.createdAt === "string" && row.createdAt ? row.createdAt.slice(0, 80) : stamp(),
        updatedAt: typeof row.updatedAt === "string" && row.updatedAt ? row.updatedAt.slice(0, 80) : stamp(),
        ...normalizeBotModel(row),
        telegramUsername: telegramBotUsername(row.telegramUsername),
        knowledge: normalizeBotKnowledge(row.knowledge).knowledge,
        ...(Array.isArray(row.knowledgeDocumentIds) ? { knowledgeDocumentIds: [...new Set(row.knowledgeDocumentIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0 && id.length <= 200))].slice(0, 100) } : {}),
      };
      const parsed = AgentDefinitionSchema.safeParse(candidate);
      if (parsed.success) fleet.agents.push(parsed.data as AgentDefinition);
    }
  }
  if (Array.isArray(input.deployments)) {
    for (const row of input.deployments) {
      if (!isRecord(row) || typeof row.id !== "string" || typeof row.agentId !== "string") continue;
      fleet.deployments.push({
        id: row.id,
        agentId: row.agentId,
        agentVersion: typeof row.agentVersion === "number" ? row.agentVersion : 1,
        target: row.target === "hosted-worker" ? "hosted-worker" : "local-worker",
        state: row.state === "local-ready" ? "local-ready" : "external-required",
        workerId: typeof row.workerId === "string" ? row.workerId : null,
        heartbeatAt: typeof row.heartbeatAt === "string" ? row.heartbeatAt : null,
        error: typeof row.error === "string" ? row.error.slice(0, 300) : "",
      });
    }
  }
  if (Array.isArray(input.runs)) {
    for (const row of input.runs) {
      if (!isRecord(row) || typeof row.id !== "string" || !row.id.trim() || typeof row.agentId !== "string" || !row.agentId.trim()) continue;
      const state = typeof row.state === "string" && ["queued", "running", "waiting_approval", "waiting_external", "paused", "completed", "failed", "canceled", "cancel_requested"].includes(row.state)
        ? (row.state as RunState)
        : "failed";
      const plan = readPlan(row.plan);
      const evidence = readAgentRunEvidence(row.id, row, plan);
      const run: AgentRun = {
        id: row.id,
        agentId: row.agentId,
        parentId: typeof row.parentId === "string" ? row.parentId : null,
        depth: row.depth === 1 ? 1 : 0,
        goal: typeof row.goal === "string" ? row.goal.slice(0, 2_000) : "",
        state,
        step: typeof row.step === "number" && Number.isSafeInteger(row.step) ? Math.min(20, Math.max(0, row.step)) : 0,
        maxSteps: typeof row.maxSteps === "number" && Number.isFinite(row.maxSteps) ? Math.min(20, Math.max(1, Math.floor(row.maxSteps))) : 4,
        workerId: typeof row.workerId === "string" ? row.workerId : null,
        leaseUntil: typeof row.leaseUntil === "string" ? row.leaseUntil : null,
        approvedActions: Array.isArray(row.approvedActions) ? row.approvedActions.filter((item): item is string => typeof item === "string").slice(0, 12) : [],
        pendingApproval: readApproval(row.pendingApproval),
        approvalHistory: Array.isArray(row.approvalHistory) ? row.approvalHistory.map(readApproval).filter((approval): approval is RunApproval => !!approval).slice(-40) : [],
        agentVersion: typeof row.agentVersion === "number" ? row.agentVersion : undefined,
        chatId: typeof row.chatId === "string" ? row.chatId : undefined,
        scheduleId: typeof row.scheduleId === "string" ? row.scheduleId : undefined,
        scheduledAt: typeof row.scheduledAt === "string" ? row.scheduledAt : undefined,
        execution: isRecord(row.execution) ? {
          provider: typeof row.execution.provider === "string" ? row.execution.provider : null,
          tier: normalizeBotModel({ chatTier: row.execution.tier }).chatTier ?? null,
          instructions: typeof row.execution.instructions === "string" ? row.execution.instructions.slice(0, 2000) : "",
          knowledge: typeof row.execution.knowledge === "string" ? row.execution.knowledge.slice(0, 12000) : "",
          projectId: typeof row.execution.projectId === "string" ? row.execution.projectId : null,
          memory: row.execution.memory === "on" ? "on" : "off",
        } : undefined,
        delegations: row.delegations === undefined ? undefined : readDelegations(row.delegations),
        modelOperation: readModelOperation(row.modelOperation),
        approvals: readApprovals(row.approvals),
        configuration: readConfiguration(row.configuration),
        stepResults: evidence.stepResults,
        verification: evidence.verification,
        externalOperation: evidence.externalOperation,
        delegationScope: isRecord(row.delegationScope) ? { tools: toolList(row.delegationScope.tools), projectId: typeof row.delegationScope.projectId === "string" ? row.delegationScope.projectId : null, memory: row.delegationScope.memory === "on" ? "on" : "off" } : undefined,
        plan,
        definition: readRunDefinition(row.definition),
        completion: evidence.completion,
        executionRuntime: row.executionRuntime === "scheduled-local" || row.executionRuntime === "server-local" ? row.executionRuntime : "browser-local",
        executionTarget: row.executionTarget === "hosted-worker" || row.executionTarget === "local-worker" ? row.executionTarget : "browser",
        persistent: isRecord(row.persistent) && row.persistent.enabled === true && typeof row.persistent.startedAt === "string" && typeof row.persistent.deadlineAt === "string" && typeof row.persistent.nextCheckInAt === "string" && typeof row.persistent.lastCheckpointAt === "string"
          ? { enabled: true, startedAt: row.persistent.startedAt, deadlineAt: row.persistent.deadlineAt,
              checkInMinutes: row.persistent.checkInMinutes === 15 || row.persistent.checkInMinutes === 60 ? row.persistent.checkInMinutes : 30,
              nextCheckInAt: row.persistent.nextCheckInAt, maxModelCalls: Number.isInteger(row.persistent.maxModelCalls) ? Math.max(1, Math.min(8, Number(row.persistent.maxModelCalls))) : 4,
              modelCallsUsed: Number.isInteger(row.persistent.modelCallsUsed) ? Math.max(0, Math.min(8, Number(row.persistent.modelCallsUsed))) : 0,
              freeOnly: true, lastCheckpointAt: row.persistent.lastCheckpointAt,
              ...(row.persistent.pauseReason === "owner_check_in" || row.persistent.pauseReason === "duration_limit" || row.persistent.pauseReason === "model_call_limit" ? { pauseReason: row.persistent.pauseReason } : {}) }
          : undefined,
        stopDispatchOutcome: row.stopDispatchOutcome === "confirmed_result" || row.stopDispatchOutcome === "outcome_unknown" || row.stopDispatchOutcome === "not_dispatched"
          ? row.stopDispatchOutcome : row.cancellation === "outcome_unknown" || row.cancellation === "not_dispatched" ? row.cancellation : undefined,
        cancellation: isRecord(row.cancellation) && typeof row.cancellation.requestedAt === "string" ? { requestedAt: row.cancellation.requestedAt, acknowledgedAt: typeof row.cancellation.acknowledgedAt === "string" ? row.cancellation.acknowledgedAt : null, scope: "local-worker" } : undefined,
        result: typeof row.result === "string" ? row.result.slice(0, 4000) : "",
        error: typeof row.error === "string" ? row.error.slice(0, 500) : "",
        createdAt: typeof row.createdAt === "string" && row.createdAt ? row.createdAt.slice(0, 80) : stamp(),
        updatedAt: typeof row.updatedAt === "string" && row.updatedAt ? row.updatedAt.slice(0, 80) : stamp(),
      };
      if (AgentTaskRecordSchema.safeParse(run).success) fleet.runs.push(run);
    }
  }
  if (Array.isArray(input.runEvents)) {
    for (const row of input.runEvents) {
      if (!isRecord(row) || typeof row.id !== "string" || typeof row.runId !== "string") continue;
      fleet.runEvents.push({
        id: row.id,
        runId: row.runId,
        at: typeof row.at === "string" ? row.at : stamp(),
        kind: typeof row.kind === "string" ? row.kind.slice(0, 40) : "event",
        detail: typeof row.detail === "string" ? row.detail.slice(0, 500) : "",
      });
    }
  }
  if (Array.isArray(input.connections)) {
    for (const row of input.connections) {
      if (!isRecord(row) || typeof row.id !== "string" || typeof row.label !== "string") continue;
      const provider = row.provider;
      if (provider !== "grok" && provider !== "openai" && provider !== "anthropic" && provider !== "gemini" && provider !== "openrouter" && provider !== "ollama") continue;
      fleet.connections.push({
        id: row.id,
        provider,
        label: row.label.slice(0, 80),
        secretStored: false,
        status: row.status === "server-configured" && provider === "grok" ? "server-configured" : "unconfigured",
      });
    }
  }
  if (Array.isArray(input.mailboxes)) {
    for (const row of input.mailboxes) {
      if (!isRecord(row) || typeof row.id !== "string" || typeof row.address !== "string") continue;
      fleet.mailboxes.push({
        id: row.id,
        label: typeof row.label === "string" ? row.label.slice(0, 80) : row.address,
        address: row.address.slice(0, 120),
        status: "not_connected",
      });
    }
  }
  if (Array.isArray(input.schedules)) {
    for (const row of input.schedules) {
      if (!isRecord(row) || typeof row.id !== "string" || typeof row.name !== "string") continue;
      fleet.schedules.push({
        id: row.id,
        name: row.name.slice(0, 80),
        agentId: typeof row.agentId === "string" ? row.agentId : null,
        intervalMinutes: typeof row.intervalMinutes === "number" ? Math.min(10_080, Math.max(5, row.intervalMinutes)) : 1440,
        nextRunAt: typeof row.nextRunAt === "string" ? row.nextRunAt : stamp(),
        chatId: typeof row.chatId === "string" ? row.chatId : undefined,
        instruction: typeof row.instruction === "string" ? row.instruction.slice(0, 2000) : undefined,
        lastQueuedRunId: typeof row.lastQueuedRunId === "string" ? row.lastQueuedRunId : undefined,
        overlapPolicy: row.overlapPolicy === "parallel" || row.overlapPolicy === "skip" ? row.overlapPolicy : "queue",
        maxParallel: typeof row.maxParallel === "number" ? Math.min(4, Math.max(1, Math.floor(row.maxParallel))) : 2,
        occurrences: readOccurrences(row.occurrences),
        resultDelivery: row.resultDelivery === "conversation" ? "conversation" : "runs",
        lastAttemptAt: typeof row.lastAttemptAt === "string" ? row.lastAttemptAt : undefined,
        lastRunAt: typeof row.lastRunAt === "string" ? row.lastRunAt : null,
        enabled: row.enabled !== false,
        lastError: typeof row.lastError === "string" ? row.lastError.slice(0, 300) : "",
        lastAdmissionError: typeof row.lastAdmissionError === "string" ? row.lastAdmissionError.slice(0, 300) : undefined,
        lastExecutionError: typeof row.lastExecutionError === "string" ? row.lastExecutionError.slice(0, 300) : undefined,
        timeZone: typeof row.timeZone === "string" && row.timeZone ? row.timeZone.slice(0, 80) : "UTC",
        clockHour: typeof row.clockHour === "number" && Number.isFinite(row.clockHour) ? Math.min(23, Math.max(0, Math.floor(row.clockHour))) : null,
        clockMinute: typeof row.clockMinute === "number" && Number.isFinite(row.clockMinute) ? Math.min(59, Math.max(0, Math.floor(row.clockMinute))) : null,
        leaseWorker: typeof row.leaseWorker === "string" ? row.leaseWorker.slice(0, 80) : null,
        leaseUntil: typeof row.leaseUntil === "string" ? row.leaseUntil : null,
        lastStatus: row.lastStatus === "ran" || row.lastStatus === "failed" ? row.lastStatus : "",
        timing: row.timing === "fixed_delay" ? "fixed_delay" : "fixed_rate",
        missedPolicy: row.missedPolicy === "skip" || row.missedPolicy === "ask" || row.missedPolicy === "all" || row.missedPolicy === "review" || row.missedPolicy === "once" || row.missedPolicy === "run-once" || row.missedPolicy === "catch-up" ? row.missedPolicy : "latest",
        missedOccurrences: typeof row.missedOccurrences === "number" && Number.isFinite(row.missedOccurrences) ? Math.max(0, Math.floor(row.missedOccurrences)) : 0,
        recoveryPending: row.recoveryPending === true,
        recoveryApprovalFor: typeof row.recoveryApprovalFor === "string" ? row.recoveryApprovalFor : undefined,
        executionEnvironment: "device",
        executionTarget: row.executionTarget === "local-worker" || row.executionTarget === "hosted-worker" ? row.executionTarget : "browser",
        workerHeartbeatAt: typeof row.workerHeartbeatAt === "string" ? row.workerHeartbeatAt : undefined,
        workerId: typeof row.workerId === "string" ? row.workerId : undefined,
        skippedCount: Math.max(0, Number(row.skippedCount) || 0),
        lastVerification: row.lastVerification === "verified" || row.lastVerification === "not_met" ? row.lastVerification : "unverified",
      });
    }
  }
  if (Array.isArray(input.pins)) {
    for (const row of input.pins) {
      if (!isRecord(row) || typeof row.id !== "string" || typeof row.ref !== "string") continue;
      if (row.kind !== "project" && row.kind !== "agent" && row.kind !== "chat" && row.kind !== "file") continue;
      if (!PIN_KINDS.has(row.kind)) continue;
      fleet.pins.push({ id: row.id, kind: row.kind, ref: row.ref });
    }
  }
  if (Array.isArray(input.browserSessions)) {
    for (const row of input.browserSessions) {
      if (!isRecord(row) || typeof row.id !== "string") continue;
      fleet.browserSessions.push({
        id: row.id,
        runId: typeof row.runId === "string" ? row.runId : null,
        url: typeof row.url === "string" ? row.url.slice(0, 300) : "",
        title: typeof row.title === "string" ? row.title.slice(0, 160) : "",
        status: row.status === "open" ? "open" : row.status === "closed" ? "closed" : "failed",
        lastAction: typeof row.lastAction === "string" ? row.lastAction.slice(0, 300) : "",
        excerpt: typeof row.excerpt === "string" ? row.excerpt.slice(0, 500) : "",
        excerptTruncated: row.excerptTruncated === true || (typeof row.excerpt === "string" && row.excerpt.length > 500),
        evidenceId: typeof row.evidenceId === "string" ? row.evidenceId : undefined,
        updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : stamp(),
      });
    }
  }
  fleet.mailboxes = fleet.mailboxes.slice(0, 500);
  fleet.runEvents = fleet.runEvents.slice(0, 400);
  return fleet;
}

function readApprovals(value: unknown): LegacyRunApproval[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row) => isRecord(row) && typeof row.stepId === "string" && typeof row.action === "string" && (FLEET_TOOLS as readonly string[]).includes(row.action) && typeof row.fingerprint === "string" && typeof row.approvedAt === "string" && typeof row.expiresAt === "string")
    .slice(0, 20).map((row) => ({ stepId: row.stepId.slice(0, 40), action: row.action as FleetTool, fingerprint: row.fingerprint.slice(0, 12000), approvedAt: row.approvedAt, expiresAt: row.expiresAt, ...(typeof row.consumedAt === "string" ? { consumedAt: row.consumedAt } : {}) }));
}

function readRunDefinition(value: unknown): RunDefinition | undefined {
  if (!isRecord(value) || !Number.isInteger(value.version) || !Array.isArray(value.tools)) return undefined;
  return { version: value.version as number, tools: toolList(value.tools), projectId: typeof value.projectId === "string" ? value.projectId : null,
    memory: value.memory === "on" ? "on" : "off", approval: value.approval === "automatic" ? "automatic" : "ask", maxSteps: typeof value.maxSteps === "number" ? Math.max(1, Math.min(20, Math.floor(value.maxSteps))) : 4,
    maxDelegatedChildren: typeof value.maxDelegatedChildren === "number" && Number.isSafeInteger(value.maxDelegatedChildren)
      && value.maxDelegatedChildren >= 1 && value.maxDelegatedChildren <= PLAN_MAX_CHILDREN ? value.maxDelegatedChildren : PLAN_MAX_CHILDREN,
    maxModelCalls: typeof value.maxModelCalls === "number" && Number.isSafeInteger(value.maxModelCalls)
      && value.maxModelCalls >= 0 && value.maxModelCalls <= MAX_AGENT_MODEL_CALLS ? value.maxModelCalls : MAX_AGENT_MODEL_CALLS };
}
function readCompletion(value: unknown): RunCompletion | undefined {
  if (!isRecord(value) || !["finished", "budget_exhausted", "no_results"].includes(String(value.execution))) return undefined;
  const parsed = RunCompletionSchema.safeParse({
    execution: value.execution,
    objective: "unverified",
    evidence: Array.isArray(value.evidence) ? value.evidence.filter((item): item is string => typeof item === "string").slice(0, 20).map(item => item.slice(0, 2_000)) : [],
  });
  return parsed.success ? parsed.data as RunCompletion : undefined;
}
function readOccurrences(value: unknown): ScheduleOccurrence[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): ScheduleOccurrence[] => {
    if (!isRecord(row) || typeof row.updatedAt !== "string" || typeof row.state !== "string" ||
        (row.state !== "skipped" && !Object.hasOwn(NEXT_STATE, row.state))) return [];
    const id = row.id ?? row.runId;
    const dueAt = row.dueAt ?? row.scheduledAt;
    if (typeof id !== "string" || typeof dueAt !== "string") return [];
    return [{ id, dueAt, runId: typeof row.runId === "string" ? row.runId : undefined,
      updatedAt: row.updatedAt, state: row.state as ScheduleOccurrence["state"],
      detail: typeof row.detail === "string" ? row.detail.slice(0, 500) : "",
      missedCount: typeof row.missedCount === "number" && Number.isFinite(row.missedCount) ? Math.max(0, Math.floor(row.missedCount)) : 0,
      destinationChatId: typeof row.destinationChatId === "string" ? row.destinationChatId : undefined,
      deliveredAt: typeof row.deliveredAt === "string" ? row.deliveredAt : undefined,
      deliveryError: typeof row.deliveryError === "string" ? row.deliveryError.slice(0, 500) : undefined }];
  }).slice(-100);
}

function snapshotDefinition(agent: AgentDefinition): RunDefinition {
  return { version: agent.version, tools: [...agent.tools], projectId: agent.projectId, memory: agent.memory, approval: agent.approval, maxSteps: agent.maxSteps, maxDelegatedChildren: agent.maxDelegatedChildren, maxModelCalls: agent.maxModelCalls };
}

function readPlan(value: unknown): PlanStep[] {
  if (!Array.isArray(value) || value.length > MAX_AGENT_PLAN_STEPS) return [];
  const steps: PlanStep[] = [];
  const allowedKeys = new Set(["id", "title", "tool", "dependsOn", "need", "input", "selection", "inputFrom"]);
  for (const row of value) {
    if (!isRecord(row) || Object.keys(row).some(key => !allowedKeys.has(key)) || typeof row.id !== "string" || typeof row.tool !== "string") return [];
    if (!(FLEET_TOOLS as readonly string[]).includes(row.tool)) return [];
    if (row.title !== undefined && typeof row.title !== "string") return [];
    if (row.selection !== undefined && row.selection !== "goal" && row.selection !== "template") return [];
    if (row.need !== undefined && !["none", "search", "browser", "gmail", "model"].includes(String(row.need))) return [];
    const dependsOn = row.dependsOn === undefined ? [] : row.dependsOn;
    if (!Array.isArray(dependsOn) || dependsOn.length > MAX_AGENT_PLAN_STEPS || dependsOn.some(item => typeof item !== "string")) return [];
    let inputFrom: PlanStep["inputFrom"];
    if (row.inputFrom !== undefined) {
      if (!isRecord(row.inputFrom) || typeof row.inputFrom.stepId !== "string" || (row.inputFrom.field !== "output" && row.inputFrom.field !== "recordIds")) return [];
      inputFrom = { stepId: row.inputFrom.stepId, field: row.inputFrom.field };
    }
    if (row.input !== undefined && !isRecord(row.input)) return [];
    const candidate = {
      id: row.id,
      title: typeof row.title === "string" ? row.title : "",
      tool: row.tool as FleetTool,
      ...(row.selection === "goal" || row.selection === "template" ? { selection: row.selection } : {}),
      dependsOn,
      ...(inputFrom ? { inputFrom } : {}),
      need: row.need === "search" || row.need === "browser" || row.need === "gmail" || row.need === "model" ? row.need : "none",
      ...(isRecord(row.input) ? { input: row.input } : {}),
    };
    const parsed = FleetToolCallSchema.safeParse(candidate);
    if (!parsed.success) return [];
    steps.push(parsed.data as PlanStep);
  }
  return steps;
}

function withFleet(ws: Workspace, fleet: FleetShape): Workspace {
  return { ...ws, ...fleet };
}

function event(fleet: FleetShape, runId: string, at: string, kind: string, detail: string, id = nid("ev")): RunEvent {
  const record = { id, runId, at, kind, detail: detail.slice(0, 500) };
  fleet.runEvents.unshift(record);
  fleet.runEvents = fleet.runEvents.slice(0, 400);
  return record;
}

export function addAgentFromTemplate(ws: Workspace, templateName: string, now?: string): { ok: true; ws: Workspace; agent: AgentDefinition } | { ok: false; error: string } {
  const template = AGENT_TEMPLATES.find((item) => item.name === templateName);
  if (!template) return { ok: false, error: "That template is not in the library." };
  const at = stamp(now);
  const agent: AgentDefinition = { ...template, tools: [...template.tools], id: nid("agent"), version: 1, archived: false, projectId: null, createdAt: at, updatedAt: at };
  return { ok: true, agent, ws: { ...ws, agents: [agent, ...ws.agents] } };
}

export type BotDraft = {
  name: string;
  instructions: string;
  tools: FleetTool[];
  maxConcurrentRuns?: number;
  maxDelegatedChildren?: number;
  maxModelCalls?: number;
  description?: string;
  projectId?: string | null;
  chatProvider?: string | null;
  chatTier?: ModelTier | null;
  knowledge?: string;
  knowledgeDocumentIds?: string[];
  telegramUsername?: string;
};

function telegramBotUsername(value: unknown): string {
  if (typeof value !== "string") return "";
  const raw = value.trim().replace(/^@/, "");
  return /^[a-z0-9_]{2,29}bot$/i.test(raw) ? raw : "";
}

export function addCustomAgent(
  ws: Workspace,
  input: BotDraft,
  now?: string,
): { ok: true; ws: Workspace; agent: AgentDefinition } | { ok: false; error: string } {
  const name = input.name.trim().slice(0, 80);
  if (!name) return { ok: false, error: "Name the agent." };
  if (input.instructions.trim().length > 2000) return { ok: false, error: "Agent instructions exceed 2,000 characters. Shorten them before saving; nothing was truncated or saved." };
  const tools = toolList(input.tools);
  if (tools.length === 0) return { ok: false, error: "Choose at least one tool." };
  const maxConcurrentRuns = input.maxConcurrentRuns === undefined ? 1 : input.maxConcurrentRuns;
  if (!Number.isInteger(maxConcurrentRuns) || maxConcurrentRuns < 1 || maxConcurrentRuns > MAX_AGENT_CONCURRENT_RUNS) {
    return { ok: false, error: `Choose a concurrent-run limit from 1 to ${MAX_AGENT_CONCURRENT_RUNS}.` };
  }
  const maxDelegatedChildren = input.maxDelegatedChildren === undefined ? PLAN_MAX_CHILDREN : input.maxDelegatedChildren;
  if (!Number.isInteger(maxDelegatedChildren) || maxDelegatedChildren < 1 || maxDelegatedChildren > PLAN_MAX_CHILDREN) {
    return { ok: false, error: `Choose a delegated child-run limit from 1 to ${PLAN_MAX_CHILDREN}.` };
  }
  const maxModelCalls = input.maxModelCalls === undefined ? MAX_AGENT_MODEL_CALLS : input.maxModelCalls;
  if (!Number.isInteger(maxModelCalls) || maxModelCalls < 0 || maxModelCalls > MAX_AGENT_MODEL_CALLS) {
    return { ok: false, error: `Choose a per-run model-call limit from 0 to ${MAX_AGENT_MODEL_CALLS}.` };
  }
  const at = stamp(now);
  const telegramUsername = telegramBotUsername(input.telegramUsername);
  if (input.telegramUsername?.trim() && !telegramUsername) return { ok: false, error: "Use a Telegram bot username of 5–32 letters, numbers, or underscores ending in bot." };
  const knowledge = normalizeBotKnowledge(input.knowledge);
  if (knowledge.rejected) return { ok: false, error: knowledge.rejected };
  const agent: AgentDefinition = {
    id: nid("agent"),
    name,
    description: input.description?.trim().slice(0, 400) || "Custom bot",
    role: "custom",
    instructions: input.instructions.trim().slice(0, 2000),
    version: 1,
    tools,
    projectId: ws.projects.some((project) => project.id === input.projectId) ? input.projectId! : null,
    memory: "off",
    maxSteps: Math.min(8, Math.max(1, tools.length)),
    maxConcurrentRuns,
    maxDelegatedChildren,
    maxModelCalls,
    approval: tools.some((tool) => tool === "browser" || tool === "gmail_send") ? "ask" : "automatic",
    archived: false,
    createdAt: at,
    updatedAt: at,
    ...normalizeBotModel(input),
    telegramUsername,
    knowledge: knowledge.knowledge,
    knowledgeDocumentIds: [...new Set((input.knowledgeDocumentIds ?? []).filter((id) => typeof id === "string" && id.length <= 200))].slice(0, 100),
  };
  return { ok: true, agent, ws: { ...ws, agents: [agent, ...ws.agents] } };
}

export function editBot(ws: Workspace, id: string, draft: BotDraft): ReturnType<typeof addCustomAgent> {
  const original = ws.agents.find((agent) => agent.id === id && !agent.archived);
  if (!original) return { ok: false, error: "This bot is no longer available." };
  if (ws.runs.some((run) => run.agentId === id && !TERMINAL.has(run.state))) {
    return { ok: false, error: "Finish or stop this bot’s open runs before changing its configuration." };
  }
  const checked = addCustomAgent(ws, draft);
  if (!checked.ok) return checked;
  const agent = {
    ...original,
    name: checked.agent.name,
    description: checked.agent.description,
    instructions: checked.agent.instructions,
    tools: checked.agent.tools,
    projectId: checked.agent.projectId,
    chatProvider: checked.agent.chatProvider ?? null,
    chatTier: checked.agent.chatTier ?? null,
    knowledge: checked.agent.knowledge ?? "",
    telegramUsername: draft.telegramUsername === undefined ? original.telegramUsername : checked.agent.telegramUsername,
    knowledgeDocumentIds: draft.knowledgeDocumentIds === undefined ? original.knowledgeDocumentIds : checked.agent.knowledgeDocumentIds,
    approval: original.approval === "ask" ? "ask" as const : checked.agent.approval,
    maxSteps: checked.agent.maxSteps,
    maxConcurrentRuns: draft.maxConcurrentRuns === undefined ? original.maxConcurrentRuns : checked.agent.maxConcurrentRuns,
    maxDelegatedChildren: draft.maxDelegatedChildren === undefined ? original.maxDelegatedChildren : checked.agent.maxDelegatedChildren,
    maxModelCalls: draft.maxModelCalls === undefined ? original.maxModelCalls : checked.agent.maxModelCalls,
    updatedAt: checked.agent.updatedAt,
    version: original.version + 1,
  };
  return { ok: true, agent, ws: { ...ws, agents: ws.agents.map((item) => item.id === id ? agent : item) } };
}

export function togglePin(ws: Workspace, kind: FleetPin["kind"], ref: string): Workspace {
  const id = ref.trim();
  if (!id || !PIN_KINDS.has(kind)) return ws;
  const existing = ws.pins.find((pin) => pin.kind === kind && pin.ref === id);
  if (existing) return { ...ws, pins: ws.pins.filter((pin) => pin.id !== existing.id) };
  if (ws.pins.length >= 24) return ws;
  return { ...ws, pins: [{ id: nid("pin"), kind, ref: id }, ...ws.pins] };
}

export function addConnection(ws: Workspace, provider: ProviderConnection["provider"], label: string, serverGrok = false): { ok: true; ws: Workspace } | { ok: false; error: string } {
  const name = label.trim().slice(0, 80);
  if (!name) return { ok: false, error: "Name the connection." };
  const row: ProviderConnection = {
    id: nid("conn"),
    provider,
    label: name,
    secretStored: false,
    status: provider === "grok" && serverGrok ? "server-configured" : "unconfigured",
  };
  return { ok: true, ws: { ...ws, connections: [row, ...ws.connections] } };
}

export function addMailbox(ws: Workspace, label: string, address: string): { ok: true; ws: Workspace } | { ok: false; error: string } {
  const email = address.trim().slice(0, 120);
  if (!EMAIL.test(email)) return { ok: false, error: "That email address is not usable. Nothing was connected." };
  if (ws.mailboxes.length >= 500) return { ok: false, error: "This browser copy holds 500 mailbox records. That is a storage guard, not a Gmail limit." };
  const row: MailboxAccount = { id: nid("mail"), label: label.trim().slice(0, 80) || email, address: email, status: "not_connected" };
  return { ok: true, ws: { ...ws, mailboxes: [row, ...ws.mailboxes] } };
}

export function gmailConnectAttempt(): { ok: false; error: string } {
  return { ok: false, error: "Google OAuth is not configured. No mailbox was connected and no message was read or sent." };
}

export function addSchedule(ws: Workspace, name: string, agentId: string | null, intervalMinutes: number, now?: string, timeZone = "UTC", clockHour: number | null = null, clockMinute = 0, instruction?: string): { ok: true; ws: Workspace } | { ok: false; error: string } {
  const title = name.trim().slice(0, 80);
  if (!title) return { ok: false, error: "Name the schedule." };
  if (instruction !== undefined && (!instruction.trim() || instruction.trim().length > 2000)) return { ok: false, error: "Enter a task instruction of 1 to 2,000 characters." };
  if (clockHour != null && (!Number.isInteger(clockHour) || clockHour < 0 || clockHour > 23)) return { ok: false, error: "Enter a whole hour from 0 to 23." };
  if (clockHour != null && !zoneIsValid(timeZone)) return { ok: false, error: "Enter a valid time zone." };
  if (agentId && !ws.agents.some((agent) => agent.id === agentId && !agent.archived)) return { ok: false, error: "Choose an active bot." };
  const at = stamp(now);
  const minutes = Math.min(10_080, Math.max(5, intervalMinutes || 1440));
  const hour = clockHour == null ? null : Math.min(23, Math.max(0, Math.floor(clockHour)));
  const minute = Number.isFinite(clockMinute) ? Math.min(59, Math.max(0, Math.floor(clockMinute))) : 0;
  const clock = hour == null ? null : nextClock(at, timeZone, hour, minute);
  const job: ScheduleJob = {
    id: nid("job"),
    name: title,
    instruction: instruction?.trim(),
    agentId,
    intervalMinutes: minutes,
    nextRunAt: clock?.at ?? at,
    lastRunAt: null,
    resultDelivery: "runs",
    overlapPolicy: "queue",
    occurrences: [],
    enabled: true,
    lastError: "",
    lastAdmissionError: "",
    lastExecutionError: "",
    timeZone: clock?.zone ?? "UTC",
    clockHour: hour,
    clockMinute: hour == null ? null : minute,
    leaseWorker: null,
    leaseUntil: null,
    lastStatus: "",
    timing: "fixed_rate",
    missedPolicy: "latest",
    missedOccurrences: 0,
    executionEnvironment: "device",
  };
  return { ok: true, ws: { ...ws, schedules: [job, ...ws.schedules] } };
}

export function setScheduleEnabled(ws: Workspace, id: string, enabled: boolean, now = stamp(), runMissed = false): Workspace {
  return { ...ws, schedules: ws.schedules.map((job) => {
    if (job.id !== id || job.enabled === enabled) return job;
    let nextRunAt = job.nextRunAt;
    if (enabled && (!Number.isFinite(Date.parse(nextRunAt)) || !Number.isFinite(Date.parse(now)))) {
      return { ...job, enabled: false, lastAdmissionError: "The schedule has an invalid due time. Nothing was queued.", lastError: "The schedule has an invalid due time. Nothing was queued." };
    }
    if (enabled && job.clockHour != null) {
      const zone = clockZone(job.timeZone);
      if (!zone.ok) return { ...job, enabled: false, lastAdmissionError: zone.error, lastError: zone.error };
      if (!runMissed && Date.parse(nextRunAt) <= Date.parse(now)) nextRunAt = nextClock(now, zone.zone, job.clockHour, job.clockMinute ?? 0).at;
    } else if (enabled && !runMissed && Date.parse(nextRunAt) <= Date.parse(now)) {
      nextRunAt = new Date(Date.parse(now) + job.intervalMinutes * 60_000).toISOString();
    }
    return { ...job, enabled, nextRunAt, ...(enabled ? { lastAdmissionError: "", lastError: "" } : {}), recoveryPending: false, recoveryApprovalFor: enabled && runMissed ? nextRunAt : undefined };
  }) };
}

export function deployAgent(ws: Workspace, agentId: string, target: "local-worker" | "hosted-worker", now?: string): { ok: true; ws: Workspace } | { ok: false; error: string } {
  const agent = ws.agents.find((item) => item.id === agentId && !item.archived);
  if (!agent) return { ok: false, error: "That agent is not on this device." };
  const at = stamp(now);
  const record: DeploymentRecord = target === "local-worker"
    ? { id: nid("dep"), agentId, agentVersion: agent.version, target, state: "local-ready", workerId: "browser-worker", heartbeatAt: at, error: "" }
    : { id: nid("dep"), agentId, agentVersion: agent.version, target, state: "external-required", workerId: null, heartbeatAt: null, error: "No hosted worker is provisioned. This record does not start a remote process." };
  return { ok: true, ws: { ...ws, deployments: [record, ...ws.deployments.filter((item) => item.agentId !== agentId)] } };
}

export function enqueueRun(ws: Workspace, agentId: string, goal: string, now?: string, parentId: string | null = null, depth = 0, runId = nid("run")): { ok: true; ws: Workspace; run: AgentRun } | { ok: false; error: string } {
  if (ws.halted) return { ok: false, error: "Emergency stop is on. No new action can run." };
  const taskInput = AgentTaskRequestSchema.safeParse({ agentId, goal, parentId, depth });
  if (!taskInput.success) {
    if (typeof goal === "string" && goal.trim().length > 2_000) return { ok: false, error: "The task exceeds 2,000 characters. Shorten it before queueing; nothing was truncated or queued." };
    if (typeof goal === "string" && !goal.trim()) return { ok: false, error: "Write what the agent should do." };
    return { ok: false, error: "The task identity or delegation scope is invalid. Nothing was queued." };
  }
  agentId = taskInput.data.agentId;
  const text = taskInput.data.goal;
  parentId = taskInput.data.parentId;
  depth = taskInput.data.depth;
  const agent = ws.agents.find((item) => item.id === agentId && !item.archived);
  if (!agent) return { ok: false, error: "That agent is not on this device." };
  if (ws.runs.length >= 200) return { ok: false, error: "Too many runs are stored on this device." };
  const unavailable = explicitGoalTools(text).filter(tool => !agent.tools.includes(tool));
  if (unavailable.length) return { ok: false, error: `This goal requires ${unavailable.join(", ")}. Choose a bot with the required permission. The bot has no substitute workflow for this request.` };
  const plan = buildTaskPlan(text, agent.tools);
  if (plan.length > MAX_AGENT_PLAN_STEPS) {
    return { ok: false, error: `This task requires ${plan.length} tool steps, but a Fleet run supports at most ${MAX_AGENT_PLAN_STEPS}. Narrow or split the task before queueing; nothing was queued.` };
  }
  if (plan.filter((step) => step.tool === "model").length > agent.maxModelCalls) {
    return { ok: false, error: "This goal's plan exceeds the agent's saved model-call limit. Raise the reviewed limit or choose a goal that does not require model calls." };
  }
  const at = stamp(now);
  const run: AgentRun = {
    id: runId,
    agentId,
    parentId,
    depth: depth === 1 ? 1 : 0,
    goal: text,
    state: "queued",
    step: 0,
    maxSteps: agent.maxSteps,
    workerId: null,
    leaseUntil: null,
    approvedActions: [],
    agentVersion: agent.version,
    execution: { provider: agent.chatProvider || null, tier: agent.chatTier || null, instructions: agent.instructions, knowledge: agent.knowledge || "", projectId: agent.projectId, memory: agent.memory },
    configuration: configurationOf(agent),
    stepResults: [],
    approvalHistory: [],
    verification: { state: "unverified", detail: "The requested objective has not been verified." },
    plan,
    definition: snapshotDefinition(agent),
    executionRuntime: runId.startsWith("scheduled:") ? "scheduled-local" : "browser-local",
    result: "",
    error: "",
    createdAt: at,
    updatedAt: at,
  };
  if (!AgentTaskRecordSchema.safeParse(run).success) return { ok: false, error: "The task could not be saved against the execution contract. Nothing was queued." };
  const fleet = readFleet(ws);
  event(fleet, run.id, at, "task_created", `Queued ${agent.name}.`);
  return { ok: true, run, ws: withFleet(ws, { ...fleet, runs: [run, ...fleet.runs] }) };
}

export function reviewedRunOperation(run: AgentRun, agent: AgentDefinition): string {
  return JSON.stringify({ run: run.id, agent: run.agentId, agentVersion: agent.version, pinnedVersion: run.agentVersion, step: run.step, tool: run.plan[run.step]?.tool, goal: run.goal, destination: quoteUrl(run.goal), projectId: agent.projectId, memory: agent.memory, approval: agent.approval, tools: agent.tools, chatId: run.chatId, scheduleId: run.scheduleId });
}

export function runOperationFingerprint(run: AgentRun, agent: AgentDefinition): string {
  return JSON.stringify({ runId: run.id, agentId: agent.id, agentVersion: agent.version, projectId: agent.projectId, goal: run.goal, planVersion: run.planVersion ?? 0, plan: run.plan, step: run.step });
}

export function enqueueConfiguredRun(ws: Workspace, agentId: string, goal: string, inputs?: Partial<Record<FleetTool, PlanStep["input"]>>, now?: string): ReturnType<typeof enqueueRun> {
  const agent = ws.agents.find(item => item.id === agentId);
  if (agent?.tools.includes("model") && !agent.chatProvider) return { ok: false, error: "Select a connected answer provider in this bot's configuration before queueing a model step." };
  for (const tool of ["gmail_read", "gmail_send"] as const) {
    if (!agent?.tools.includes(tool)) continue;
    const input = inputs?.[tool];
    if (!input?.accountId || !EMAIL.test(input.accountId) || !input.connectionVersion) return { ok: false, error: "Select the current connected Gmail account before queueing this step." };
    if (tool === "gmail_send" && (!input.recipients?.length || input.recipients.length > 50 || input.recipients.some(recipient => !EMAIL.test(recipient) || /[\r\n<>;,]/.test(recipient)) || !input.body?.trim() || input.body.length > 8000 || (input.subject?.length ?? 0) > 1000 || /[\r\n]/.test(input.subject ?? ""))) return { ok: false, error: "Review the recipients, subject and message (up to 8,000 characters). Nothing was queued." };
  }
  const made = enqueueRun(ws, agentId, goal, now);
  if (!made.ok) return made;
  const run = { ...made.run, plan: made.run.plan.map(step => ({ ...step, ...(inputs?.[step.tool] ? { input: { ...inputs[step.tool], ...(inputs[step.tool]?.recipients ? { recipients: [...inputs[step.tool]!.recipients!] } : {}) } } : {}) })) };
  return { ...made, run, ws: { ...made.ws, runs: made.ws.runs.map(item => item.id === run.id ? run : item) } };
}


export type PersistentRunOptions = { durationHours: 1 | 2 | 4 | 8; checkInMinutes: 15 | 30 | 60; maxModelCalls?: number };
export function enqueuePersistentRun(ws: Workspace, agentId: string, goal: string, options: PersistentRunOptions, chatId?: string, now = stamp()): ReturnType<typeof enqueueConfiguredRun> {
  if (ws.halted) return { ok: false, error: "Emergency stop is on. No persistent task was queued." };
  if (![1, 2, 4, 8].includes(options.durationHours) || ![15, 30, 60].includes(options.checkInMinutes) || (options.maxModelCalls != null && (!Number.isInteger(options.maxModelCalls) || options.maxModelCalls < 1 || options.maxModelCalls > 8))) return { ok: false, error: "Choose a supported duration, check-in cadence and model-call limit." };
  const at = stamp(now);
  const made = enqueueConfiguredRun(ws, agentId, goal, undefined, at);
  if (!made.ok) return made;
  if (made.run.plan.some(step => step.tool === "delegate")) return { ok: false, error: "Persistent tasks do not support delegation yet. Queue this goal as a standard run or remove the delegation request." };
  const maxModelCalls = Number.isInteger(options.maxModelCalls) ? Math.max(1, Math.min(8, options.maxModelCalls!)) : 4;
  const persistent = { enabled: true as const, startedAt: at, deadlineAt: new Date(Date.parse(at) + options.durationHours * 3_600_000).toISOString(),
    checkInMinutes: options.checkInMinutes, nextCheckInAt: new Date(Date.parse(at) + options.checkInMinutes * 60_000).toISOString(),
    maxModelCalls, modelCallsUsed: 0, freeOnly: true as const, lastCheckpointAt: at };
  const run: AgentRun = { ...made.run, chatId, executionTarget: "hosted-worker", executionRuntime: "scheduled-local", persistent };
  return { ...made, run, ws: withFleet(made.ws, { ...readFleet(made.ws), runs: made.ws.runs.map(item => item.id === run.id ? run : item) }) };
}

export function approveRunAction(ws: Workspace, runId: string, actionId: string, now = stamp()): Workspace {
  if (ws.halted) return ws;
  const runs = ws.runs.map((run) => {
    const pending = run.pendingApproval;
    const agent = ws.agents.find((item) => item.id === run.agentId && !item.archived);
    const step = run.plan[run.step];
    if (run.id !== runId || run.state !== "waiting_approval" || !pending || pending.state !== "requested" || pending.id !== actionId || !agent || !step) return run;
    if (pending.expiresAt <= now || pending.binding !== actionBinding(run, agent, step)) {
      return { ...run, pendingApproval: { ...pending, state: pending.expiresAt <= now ? "expired" as const : "superseded" as const, updatedAt: now }, state: "queued" as const, error: "The reviewed action expired or changed. Review the new request before it runs.", updatedAt: now };
    }
    return { ...run, approvedActions: [], pendingApproval: { ...pending, state: "granted" as const, updatedAt: now }, state: "queued" as const, error: "", updatedAt: now };
  });
  return runs.some((run, index) => run !== ws.runs[index]) ? { ...ws, runs } : ws;
}

export function assignDelegation(ws: Workspace, runId: string, index: number, agentId: string): Workspace {
  if (ws.halted) return ws;
  return { ...ws, runs: ws.runs.map((run) => {
    if (run.id !== runId || run.depth > 0 || run.step > 0 || run.state !== "queued") return run;
    const chosen = ws.agents.find((item) => item.id === agentId && !item.archived);
    if (!chosen) return run;
    const goals = delegationGoals(run.goal, maxDelegatedChildrenForRun(run));
    if (!goals[index]) return run;
    const assignments = goals.map((goal, i) => run.delegations?.[i] || { agentId: run.agentId, goal, allowedTools: (run.configuration?.tools ?? []).filter(tool => tool !== "delegate"), maxSteps: run.maxSteps });
    assignments[index] = { agentId, goal: goals[index], allowedTools: chosen.tools.filter((tool) => tool !== "delegate"), maxSteps: Math.min(run.maxSteps, chosen.maxSteps) };
    return { ...run, delegations: assignments, approvedActions: [] };
  }) };
}

export function revokeRunApproval(ws: Workspace, runId: string, now = stamp()): Workspace {
  return { ...ws, runs: ws.runs.map((run) => run.id === runId && run.pendingApproval && ["requested", "granted"].includes(run.pendingApproval.state)
    ? { ...run, pendingApproval: { ...run.pendingApproval, state: "revoked", updatedAt: now }, approvedActions: [], state: "paused", updatedAt: now, error: "Authorization revoked. Resume to request a new review." }
    : run) };
}

/** A batch authorizes only the exact pending requests shown in its review. */
export function approveRunBatch(ws: Workspace, requests: { runId: string; approvalId: string }[], projectId: string | null, maximum: number, now = stamp()): { ok: true; ws: Workspace; batchId: string } | { ok: false; error: string } {
  if (ws.halted || !Number.isInteger(maximum) || maximum < 1 || maximum > 50 || requests.length < 1 || requests.length > maximum || new Set(requests.map(item => item.runId)).size !== requests.length) return { ok: false, error: "Review between one and fifty distinct operations within the selected batch limit." };
  let next = ws;
  const batchId = nid("authorization-batch");
  for (const request of requests) {
    const before = next.runs.find(run => run.id === request.runId);
    if (!before || before.configuration?.projectId !== projectId) return { ok: false, error: "Every operation in a batch must belong to the reviewed project scope. Nothing was authorized." };
    next = approveRunAction(next, request.runId, request.approvalId, now);
    const granted = next.runs.find(run => run.id === request.runId);
    if (granted?.pendingApproval?.state !== "granted" || granted.pendingApproval.id !== request.approvalId) return { ok: false, error: "A reviewed operation changed or expired. Nothing in the batch was authorized." };
    next = { ...next, runs: next.runs.map(run => run.id === request.runId ? { ...run, pendingApproval: { ...run.pendingApproval!, batchId } } : run) };
  }
  return { ok: true, ws: next, batchId };
}

export function selectDelegatedAgent(agents: AgentDefinition[], parent: AgentDefinition, goal: string): AgentDefinition {
  const words = new Set(goal.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
  const wanted: FleetTool[] = /\b(search|research|sources)\b/i.test(goal) ? ["web_search", "search_notes"]
    : /\b(inbox|mail|email)\b/i.test(goal) ? ["gmail_read"] : /\b(analy[sz]e|reason|write)\b/i.test(goal) ? ["model"] : [];
  const eligible = agents.filter(agent => agent.id !== parent.id && !agent.archived && agent.projectId === parent.projectId
    && (parent.memory === "on" || agent.memory === "off") && agent.tools.some(tool => tool !== "delegate")
    && agent.tools.every(tool => tool !== "delegate" && parent.tools.includes(tool))
    && (!agent.tools.includes("model") || (agent.chatProvider === parent.chatProvider && agent.chatTier === parent.chatTier)));
  const score = (agent: AgentDefinition) => [...new Set(`${agent.name} ${agent.role}`.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])].filter(word => words.has(word)).length * 4 + wanted.filter(tool => agent.tools.includes(tool)).length * 5;
  return eligible.map(agent => ({ agent, score: score(agent) })).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.agent.tools.length - b.agent.tools.length || a.agent.id.localeCompare(b.agent.id))[0]?.agent ?? parent;
}

export function hasUnresolvedRunOutcome(run: AgentRun): boolean {
  return run.stopDispatchOutcome === "outcome_unknown"
    || run.externalOperation?.state === "dispatching" || run.externalOperation?.state === "unknown"
    || run.modelOperation?.state === "claimed" || run.modelOperation?.state === "uncertain";
}

/** Keep owner-actionable failures visible even after a run is canceled or paused. */
export function isFleetRunAttentionRequired(run: AgentRun): boolean {
  return run.state === "waiting_approval" || run.state === "waiting_external" || run.state === "failed"
    || hasUnresolvedRunOutcome(run);
}

/** Match the saved timestamp form and the locale-formatted timestamp visible to the owner. */
function fleetSearchTimestamp(value?: string): string[] {
  if (!value) return [];
  const parsed = Date.parse(value);
  return [value, ...(Number.isFinite(parsed) ? [new Date(parsed).toLocaleString()] : [])];
}

/** Search saved run and event evidence without mutating records or crossing run boundaries. */
export function fleetRunMatchesSearch(run: AgentRun, query: string, agentName = "", events: RunEvent[] = []): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const history = events.filter(event => event.runId === run.id);
  const values = [
    run.id, run.goal, run.state, run.state.replaceAll("_", " "), run.error, run.result, agentName,
    run.externalOperation?.id, run.externalOperation?.reconciliation?.disposition,
    run.externalOperation?.reconciliation?.disposition.replaceAll("_", " "),
    ...fleetSearchTimestamp(run.externalOperation?.reconciliation?.at),
    run.modelOperation?.id, run.modelOperation?.reconciliation?.disposition,
    run.modelOperation?.reconciliation?.disposition.replaceAll("_", " "),
    ...fleetSearchTimestamp(run.modelOperation?.reconciliation?.at),
    ...run.plan.map(step => step.tool),
    ...history.flatMap(event => [event.kind, event.kind.replaceAll("_", " "), event.detail, event.detail.replaceAll("_", " "), ...fleetSearchTimestamp(event.at)]),
  ];
  return values.some(value => typeof value === "string" && value.toLowerCase().includes(needle));
}

/** Apply the active history filters before promoting a focused run to the top. */
export function selectFleetRunHistory(
  runs: AgentRun[],
  filter: "all" | "attention",
  query: string,
  focusRunId?: string | null,
  getAgentName: (run: AgentRun) => string = () => "",
  events: RunEvent[] = [],
): AgentRun[] {
  const eventsByRun = new Map<string, RunEvent[]>();
  for (const item of events) {
    const existing = eventsByRun.get(item.runId);
    if (existing) existing.push(item);
    else eventsByRun.set(item.runId, [item]);
  }
  const matching = runs.filter(run => (filter === "all" || isFleetRunAttentionRequired(run))
    && fleetRunMatchesSearch(run, query, getAgentName(run), eventsByRun.get(run.id)));
  const focused = matching.find(run => run.id === focusRunId);
  return focused ? [focused, ...matching.filter(run => run.id !== focused.id)] : matching;
}

/** Merge an owner reconciliation response without dropping or duplicating its persisted history event. */
export function mergeFleetReconciliationResult(ws: Workspace, run: AgentRun, event?: RunEvent): Workspace {
  if (!ws.runs.some(item => item.id === run.id)) return ws;
  const external = run.externalOperation?.reconciliation;
  const model = run.modelOperation?.reconciliation;
  const matchesExternal = !!event && !!external && event.runId === run.id && event.kind === "external_operation_reconciled"
    && event.detail === `${run.externalOperation!.id} · ${external.disposition}` && event.at === external.at;
  const matchesModel = !!event && !!model && event.runId === run.id && event.kind === "model_outcome_reconciled"
    && event.detail === `${run.modelOperation!.id} · ${model.disposition}` && event.at === model.at;
  let runEvents = ws.runEvents;
  if (event && (matchesExternal || matchesModel)) {
    const previousIndex = ws.runEvents.findIndex(item => item.id === event.id);
    const nextEvents = ws.runEvents.filter(item => item.id !== event.id);
    if (previousIndex < 0) nextEvents.unshift(event);
    else nextEvents.splice(Math.min(previousIndex, nextEvents.length), 0, event);
    runEvents = nextEvents.slice(0, 400);
  }
  return { ...ws, runs: ws.runs.map(item => item.id === run.id ? run : item), runEvents };
}

export const FLEET_EXTERNAL_RECONCILIATION_DELAY_MS = 2 * 60_000;
export type FleetExternalResolution = "confirmed_not_sent" | "confirmed_dispatched_no_result";

/** Structural UI eligibility; the owner route still checks fresh persisted state and the dispatch grace period. */
export function isFleetExternalReconciliationCandidate(run: AgentRun): boolean {
  const operation = run.externalOperation;
  const step = run.plan[run.step];
  if (!operation || !operation.id.trim() || operation.id.length > 200
    || (operation.state !== "dispatching" && operation.state !== "unknown")
    || !step || step.id !== operation.stepId) return false;
  if (["completed", "queued", "waiting_approval"].includes(run.state)
    || run.modelOperation?.state === "claimed" || run.modelOperation?.state === "uncertain"
    || run.stepResults?.some(result => result.stepId === operation.stepId)) return false;
  return step.tool !== "model" || !run.modelOperation;
}

/** Owner-reviewed disposition of one exact external operation. This function never dispatches. */
export function reconcileFleetExternalOperation(
  ws: Workspace,
  runId: string,
  operationId: string,
  disposition: FleetExternalResolution,
  now = stamp(),
): { ok: true; workspace: Workspace; run: AgentRun; message: string } | { ok: false; error: string } {
  if (!runId.trim() || runId.length > 200 || !operationId.trim() || operationId.length > 200
    || !["confirmed_not_sent", "confirmed_dispatched_no_result"].includes(disposition)) {
    return { ok: false, error: "Select a saved run, exact external operation and supported reconciliation outcome." };
  }
  const atMs = Date.parse(now);
  if (!Number.isFinite(atMs)) return { ok: false, error: "The reconciliation timestamp is invalid. No run state changed." };
  const fleet = readFleet(ws);
  const run = fleet.runs.find(item => item.id === runId);
  if (!run) return { ok: false, error: "This run is not saved for the signed-in owner." };
  const operation = run.externalOperation;
  if (!operation || operation.id !== operationId) return { ok: false, error: "The exact external operation is no longer unresolved. Refresh the run before making another choice." };
  if (operation.state === "reconciled_not_sent" || operation.state === "reconciled_dispatched") {
    const reconciliation = operation.reconciliation;
    if (!reconciliation) return { ok: false, error: "This external reconciliation is missing its saved outcome evidence." };
    if (reconciliation.disposition !== disposition) return { ok: false, error: "This external operation was already reconciled with a different outcome." };
    const detail = `${operationId} · ${reconciliation.disposition}`;
    const existingEvent = fleet.runEvents.find(item => item.runId === run.id && item.kind === "external_operation_reconciled"
      && item.detail === detail && item.at === reconciliation.at);
    if (existingEvent) return { ok: true, workspace: ws, run, message: "This exact external operation was already reconciled. No provider call was started." };
    const runEvent: RunEvent = { id: `external-reconciliation-${operationId}`, runId: run.id, at: reconciliation.at, kind: "external_operation_reconciled", detail };
    const runEvents = [runEvent, ...fleet.runEvents.filter(item => item.id !== runEvent.id)].slice(0, 400);
    const workspace = withFleet(ws, { ...fleet, runEvents });
    return { ok: true, workspace, run, message: "This exact external operation was already reconciled. No provider call was started." };
  }
  if (operation.state !== "unknown" && operation.state !== "dispatching") return { ok: false, error: "The exact external operation is already settled. Refresh the run before making another choice." };
  if (["completed", "queued", "waiting_approval"].includes(run.state)) return { ok: false, error: "This run state cannot own an unresolved external operation. Keep it fenced and inspect the saved run." };
  if (run.modelOperation?.state === "claimed" || run.modelOperation?.state === "uncertain") return { ok: false, error: "A separate model operation is unresolved. Reconcile that exact model operation first." };
  const step = run.plan[run.step];
  if (!step || step.id !== operation.stepId || run.stepResults?.some(result => result.stepId === operation.stepId)) {
    return { ok: false, error: "The external operation does not match the current unrecorded plan step. Keep it fenced and inspect the saved run." };
  }
  if (step.tool === "model" && run.modelOperation) return { ok: false, error: "This model operation has a separate saved receipt. Use model reconciliation for that exact operation." };
  if (operation.state === "dispatching") {
    const startedAt = Date.parse(operation.startedAt);
    if (!Number.isFinite(startedAt) || atMs < startedAt || atMs - startedAt < FLEET_EXTERNAL_RECONCILIATION_DELAY_MS) {
      return { ok: false, error: "This external claim may still be running. Wait at least two minutes after its saved claim time, then refresh and check the native activity before reconciling." };
    }
  }

  const canceled = run.state === "canceled" || run.state === "cancel_requested";
  const notSent = disposition === "confirmed_not_sent";
  const reconciledOperation: NonNullable<AgentRun["externalOperation"]> = {
    ...operation,
    state: notSent ? "reconciled_not_sent" : "reconciled_dispatched",
    finishedAt: now,
    reconciliation: { disposition, at: now },
  };
  const nextRun: AgentRun = {
    ...run,
    state: canceled ? "canceled" : notSent ? "paused" : "failed",
    externalOperation: reconciledOperation,
    stopDispatchOutcome: notSent ? (run.stepResults?.length ? "confirmed_result" : "not_dispatched") : undefined,
    pendingApproval: undefined,
    approvedActions: [],
    workerId: null,
    leaseUntil: null,
    updatedAt: now,
    error: notSent
      ? canceled
        ? "The owner reconciled this external operation as not sent. The canceled run remains closed; no provider call was started."
        : "The owner reconciled this external operation as not sent. The run remains paused; resume only to request fresh approval before another attempt."
      : "The owner reconciled this external operation as dispatched, but no usable result was recovered. This run is closed without retry. Start a new run for another reviewed operation.",
  };
  const runEvents = [{ id: `external-reconciliation-${operationId}`, runId, at: now, kind: "external_operation_reconciled", detail: `${operationId} · ${disposition}` }, ...fleet.runEvents].slice(0, 400);
  const workspace = withFleet(ws, { ...fleet, runs: fleet.runs.map(item => item.id === runId ? nextRun : item), runEvents });
  return { ok: true, workspace, run: nextRun, message: nextRun.error };
}

export const MAX_ACTIVE_FLEET_RUNS = 8;
export type FleetRunCapacity = { available: boolean; active: number; limit: typeof MAX_ACTIVE_FLEET_RUNS };
export type AgentRunCapacity = { available: boolean; active: number; limit: number };

/** A live worker lease or an unresolved side effect occupies one slot, never two. */
function occupiesRunCapacity(run: AgentRun, nowMs: number): boolean {
  const leaseUntil = run.leaseUntil ? Date.parse(run.leaseUntil) : Number.NaN;
  const hasLease = run.state === "running" || run.state === "cancel_requested";
  return (hasLease && Number.isFinite(leaseUntil) && leaseUntil > nowMs) || hasUnresolvedRunOutcome(run);
}

/**
 * Count workspace-wide claims under a fixed ceiling independent of per-agent settings.
 * Queued and approval-waiting runs stay pending and use no slot.
 * Live leases and unresolved dispatch outcomes each occupy one slot; uncertain
 * provider work stays reserved even after a worker lease expires.
 */
export function fleetRunCapacity(
  ws: Pick<Workspace, "runs">,
  now: string,
  excludeRunId?: string,
): FleetRunCapacity {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) return { available: false, active: Number.MAX_SAFE_INTEGER, limit: MAX_ACTIVE_FLEET_RUNS };
  let active = 0;
  for (const run of ws.runs) {
    if (run.id !== excludeRunId && occupiesRunCapacity(run, nowMs)) active += 1;
  }
  return { available: active < MAX_ACTIVE_FLEET_RUNS, active, limit: MAX_ACTIVE_FLEET_RUNS };
}

/** Count only in-flight leases and unresolved dispatches; queued and approval-waiting work stays pending. */
export function agentRunCapacity(
  ws: Pick<Workspace, "agents" | "runs">,
  agentId: string,
  now: string,
  excludeRunId?: string,
): AgentRunCapacity {
  const agent = ws.agents.find(item => item.id === agentId && !item.archived);
  const limit = agent?.maxConcurrentRuns ?? 0;
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) return { available: false, active: Number.MAX_SAFE_INTEGER, limit };
  let active = 0;
  for (const run of ws.runs) {
    if (run.agentId !== agentId || run.id === excludeRunId) continue;
    if (occupiesRunCapacity(run, nowMs)) active += 1;
  }
  return { available: !!agent && active < limit, active, limit };
}

/** Clear only explicitly selected terminal records; active or unresolved delegation groups retain evidence. */
export function clearFinishedRuns(ws: Workspace, ids: string[]): Workspace {
  const selected = new Set(ids);
  // Keep a delegation group intact while any member can still execute or has
  // an uncertain outcome. In particular, deleting a terminal legacy parent
  // can erase the only schedule-ownership receipt for an unresolved child.
  const links = new Map<string, string[]>();
  const link = (from: string, to: string) => links.set(from, [...(links.get(from) ?? []), to]);
  for (const run of ws.runs) if (run.parentId) {
    link(run.id, run.parentId);
    link(run.parentId, run.id);
  }
  const pending = ws.runs.filter(run => !TERMINAL.has(run.state) || hasUnresolvedRunOutcome(run)).map(run => run.id);
  const protectedIds = new Set(pending);
  for (let index = 0; index < pending.length; index++) {
    for (const id of links.get(pending[index]!) ?? []) if (!protectedIds.has(id)) {
      protectedIds.add(id);
      pending.push(id);
    }
  }
  const removed = new Set(ws.runs.filter(run => selected.has(run.id) && TERMINAL.has(run.state) && !protectedIds.has(run.id)).map(run => run.id));
  return { ...ws,
    runs: ws.runs.filter(run => !removed.has(run.id)),
    runEvents: ws.runEvents.filter(event => !removed.has(event.runId)),
    browserSessions: ws.browserSessions.filter(session => !session.runId || !removed.has(session.runId)),
    schedules: ws.schedules.map(job => job.lastQueuedRunId && removed.has(job.lastQueuedRunId) ? { ...job, lastQueuedRunId: undefined } : job),
  };
}

export function pauseRun(ws: Workspace, runId: string): Workspace {
  return { ...ws, runs: ws.runs.map((run) => (run.id === runId && canTransition(run.state, "paused") ? { ...run, state: "paused", updatedAt: stamp() } : run)) };
}

export function resumeRun(ws: Workspace, runId: string, now = stamp()): Workspace {
  if (ws.halted) return ws;
  const at = stamp(now);
  return { ...ws, runs: ws.runs.map((run) => (run.id === runId && (run.state === "paused" || run.state === "waiting_external") && !hasUnresolvedRunOutcome(run) && canTransition(run.state, "queued") ? {
    ...run, state: "queued", updatedAt: at,
    ...(run.persistent ? { persistent: { ...run.persistent, nextCheckInAt: new Date(Date.parse(at) + run.persistent.checkInMinutes * 60_000).toISOString(), lastCheckpointAt: at, pauseReason: undefined } } : {}),
  } : run)) };
}

function stopDispatchOutcome(run: AgentRun): NonNullable<AgentRun["stopDispatchOutcome"]> {
  if (hasUnresolvedRunOutcome(run)) return "outcome_unknown";
  if (run.stepResults?.length || run.externalOperation?.state === "succeeded") return "confirmed_result";
  return run.state === "running" ? "outcome_unknown" : "not_dispatched";
}

export function cancelRun(ws: Workspace, runId: string, now?: string): Workspace {
  const at = stamp(now);
  const fleet = readFleet(ws);
  const runs = fleet.runs.map((run) => {
    if ((run.id !== runId && run.parentId !== runId) || !canTransition(run.state, "canceled")) return run;
    event(fleet, run.id, at, "canceled", "Stopped. Unfinished work was not marked complete.");
    return { ...run, state: "canceled" as const, error: "Local execution stopped. Completed actions were retained.", stopDispatchOutcome: stopDispatchOutcome(run), cancellation: { requestedAt: run.cancellation?.requestedAt ?? at, acknowledgedAt: at, scope: "local-worker" as const }, updatedAt: at, leaseUntil: null, approvedActions: [], pendingApproval: run.pendingApproval ? { ...run.pendingApproval, state: "revoked" as const, updatedAt: at } : undefined };
  });
  return withFleet(ws, { ...fleet, runs });
}

export function haltFleet(ws: Workspace, now?: string): Workspace {
  const at = stamp(now);
  const fleet = readFleet(ws);
  const runs = fleet.runs.map((run) => {
    if (TERMINAL.has(run.state)) return run;
    event(fleet, run.id, at, "emergency_stop", "Emergency stop canceled this run.");
    return { ...run, state: "canceled" as const, error: stopDispatchOutcome(run) === "outcome_unknown" ? "Emergency stop is on. A previously dispatched operation may still complete." : "Emergency stop is on.", stopDispatchOutcome: stopDispatchOutcome(run), cancellation: { requestedAt: run.cancellation?.requestedAt ?? at, acknowledgedAt: at, scope: "local-worker" as const }, updatedAt: at, leaseUntil: null, approvedActions: [], pendingApproval: run.pendingApproval ? { ...run.pendingApproval, state: "revoked" as const, updatedAt: at } : undefined };
  });
  return withFleet(ws, { ...fleet, runs });
}

export type BrowserReadObjective = { url: string; goal: string; capability: "read_page" };

type AdapterOutcomeDisposition = "not_sent" | "rejected" | "unknown";
type LocalAdapterFailure = { ok: false; error: string; outcome?: AdapterOutcomeDisposition };

function adapterOutcomeUnknown(outcome: { outcome?: AdapterOutcomeDisposition }): boolean {
  // An invoked adapter without an explicit safe disposition may have completed
  // its side effect even if its receipt was lost or malformed.
  return outcome.outcome !== "not_sent" && outcome.outcome !== "rejected";
}

function adapterFailureError(outcome: { error?: unknown }, fallback: string): string {
  return typeof outcome.error === "string" && outcome.error.trim() ? outcome.error.slice(0, 500) : fallback;
}

function preserveUnknownAdapterOutcome(run: AgentRun, step: PlanStep, at: string): AgentRun {
  return {
    ...run,
    externalOperation: { id: `${run.id}:${step.id}`, stepId: step.id, state: "unknown", startedAt: at },
  };
}

export type TickEnv = {
  runtime?: AgentRun["executionRuntime"];
  now: string;
  workerId: string;
  browser?: (url: string, objective: { goal: string; capability: "read_page" }) => { ok: true; title: string; excerpt: string } | { ok: false; error: string };
  search?: (query: string) => { ok: boolean; citations: { id?: string; title: string; url: string; excerpt?: string }[]; error: string };
  /** Adapters must resolve owner credentials and validate capabilities before dispatch. */
  model?: (request: FleetExternalRequest) => { ok: true; text: string; provider: string; model: string } | LocalAdapterFailure;
  gmail?: (request: FleetExternalRequest & { action: "gmail_read" | "gmail_send"; accountId: string }) => { ok: true; text: string; accountId: string; operationId: string } | LocalAdapterFailure;
  verify?: (run: AgentRun) => { met: boolean; detail: string };
  environment?: "browser" | "local-worker" | "hosted-worker";
  /** Full workspace snapshot when this worker processes only one execution target. */
  capacityRuns?: readonly AgentRun[];
};

export type FleetExternalRequest = {
  runId: string; stepId: string; goal: string; instructions: string; projectId?: string | null; taskId?: string;
  provider: string | null; modelTier: ModelTier | null;
  results: FleetStepResult[]; input: PlanStep["input"];
};

function finish(run: AgentRun, state: RunState, at: string, error = ""): AgentRun {
  return { ...run, state, error, updatedAt: at, leaseUntil: null, workerId: null };
}

function advanceWithResult(run: AgentRun, detail: string): AgentRun {
  const full = [run.result, detail].filter(Boolean).join("\n");
  const marker = "\n[Result excerpt truncated]";
  const result = full.length <= 4000 ? full : full.slice(0, 4000 - marker.length) + marker;
  return { ...run, result, step: run.step + 1 };
}

function quoteUrl(goal: string) {
  const urls = [...new Set(goal.split(/\s+/).filter((part) => HTTP.test(part)))];
  if (urls.length !== 1) return "";
  try {
    const parsed = new URL(urls[0]!);
    return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : "";
  } catch { return ""; }
}

function destinationFor(run: AgentRun, step: PlanStep): string {
  if (step.tool === "browser") return quoteUrl(step.input?.url ?? run.goal);
  if (step.tool === "gmail_read" || step.tool === "gmail_send") return `${step.input?.accountId ?? "No account selected"}${step.tool === "gmail_send" ? ` → ${(step.input?.recipients ?? []).join(", ")}` : ""}`;
  if (step.tool === "model") return run.configuration?.chatProvider ?? "No provider selected";
  return run.configuration?.projectId ?? "Permitted workspace records";
}

function actionBinding(run: AgentRun, agent: AgentDefinition, step: PlanStep): string {
  return JSON.stringify({ runId: run.id, agentId: agent.id, configuration: configurationOf(agent), step: run.step, operation: step, goal: run.goal, destination: destinationFor(run, step) });
}

function requestApproval(run: AgentRun, agent: AgentDefinition, step: PlanStep, at: string): AgentRun {
  const previous = run.pendingApproval;
  const history = previous ? [...(run.approvalHistory ?? []), { ...previous, state: previous.expiresAt <= at ? "expired" as const : previous.state === "granted" ? "superseded" as const : previous.state, updatedAt: at }].slice(-40) : run.approvalHistory ?? [];
  return finish({ ...run, approvedActions: [], approvalHistory: history, pendingApproval: {
    id: nid("approval"), tool: step.tool, stepId: step.id, binding: actionBinding(run, agent, step),
    destination: destinationFor(run, step), requestedAt: at, expiresAt: new Date(Date.parse(at) + RUN_APPROVAL_TTL_MS).toISOString(), state: "requested", updatedAt: at,
  } }, "waiting_approval", at, "Review this exact action before it runs. Authorization lasts five minutes and is used once.");
}

function consumeApproval(run: AgentRun, at: string): AgentRun {
  if (!run.pendingApproval || run.pendingApproval.state !== "granted") return run;
  return { ...run, approvedActions: [], approvalHistory: [...(run.approvalHistory ?? []), { ...run.pendingApproval, state: "consumed" as const, updatedAt: at }].slice(-40), pendingApproval: undefined };
}

function recordStep(run: AgentRun, step: PlanStep, at: string, text: string, sources: FleetStepResult["sources"] = [], empty = false, receipt?: FleetStepResult["receipt"], recordIds: string[] = []): AgentRun {
  const result: FleetStepResult = { recordIds, output: text.slice(0, 4000), id: `${run.id}:${step.id}`, stepId: step.id, tool: step.tool, at, status: empty ? "empty" : "success", text: text.slice(0, RUN_EVIDENCE_MAX_CHARS), originalLength: text.length, truncated: text.length > RUN_EVIDENCE_MAX_CHARS, sources: sources.slice(0, 30), receipt };
  return advanceWithResult({ ...run, stepResults: [...(run.stepResults ?? []).filter((item) => item.stepId !== step.id), result] }, text);
}

function validRunPlan(run: AgentRun, agent: AgentDefinition): boolean {
  if (run.plan.filter((step) => step.tool === "model").length > maxModelCallsForRun(run, agent.maxModelCalls)) return false;
  const seen = new Set<string>();
  return run.plan.length > 0 && run.plan.length <= MAX_AGENT_PLAN_STEPS && run.plan.every((step) => {
    if (!step.id || seen.has(step.id) || !agent.tools.includes(step.tool) || (run.configuration && !run.configuration.tools.includes(step.tool)) || (run.delegationScope && !run.delegationScope.tools.includes(step.tool)) || step.dependsOn.some(id => !seen.has(id))) return false;
    seen.add(step.id);
    return true;
  });
}

type ValidatedDelegatedEvidence = {
  assignments: NonNullable<AgentRun["delegations"]>;
  detail: string;
  sources: FleetStepResult["sources"];
  recordIds: string[];
};

/** Validate each completed child against its exact assignment, bounded plan, and complete step receipts. */
function validatedDelegatedEvidence(parent: AgentRun, children: AgentRun[]): ValidatedDelegatedEvidence | undefined {
  const goals = delegationGoals(parent.goal, maxDelegatedChildrenForRun(parent));
  const configuration = parent.configuration;
  const expectedAssignments = parent.delegations;
  if (!configuration || !expectedAssignments || expectedAssignments.length !== goals.length
    || children.length !== goals.length || new Set(children.map((child) => child.id)).size !== children.length) return undefined;

  const remaining = [...children];
  const assignments: NonNullable<AgentRun["delegations"]> = [];
  const details: string[] = [];
  const sources: FleetStepResult["sources"] = [];
  const recordIds: string[] = [];

  for (const [index, goal] of goals.entries()) {
    const requested = expectedAssignments[index];
    if (!requested || requested.goal !== goal || !requested.agentId.trim()
      || !Number.isSafeInteger(requested.maxSteps) || requested.maxSteps < 1 || requested.maxSteps > parent.maxSteps
      || new Set(requested.allowedTools).size !== requested.allowedTools.length) return undefined;
    const childIndex = remaining.findIndex((child) => child.id !== parent.id && child.parentId === parent.id && child.depth === 1
      && child.goal === goal && child.agentId === requested.agentId);
    if (childIndex < 0) return undefined;
    const [child] = remaining.splice(childIndex, 1);
    if (!child || child.delegations !== undefined) return undefined;

    const scope = child.delegationScope;
    const childConfiguration = child.configuration;
    if (!scope || !childConfiguration || scope.projectId !== configuration.projectId || scope.memory !== configuration.memory
      || childConfiguration.projectId !== configuration.projectId
      || (childConfiguration.memory === "on" && configuration.memory !== "on")) return undefined;

    const allowedTools = scope.tools;
    if (!allowedTools.length || new Set(allowedTools).size !== allowedTools.length
      || allowedTools.includes("delegate") || allowedTools.some((tool) => !configuration.tools.includes(tool))
      || allowedTools.some((tool) => !childConfiguration.tools.includes(tool))
      || requested.allowedTools.length !== allowedTools.length
      || requested.allowedTools.some((tool) => !allowedTools.includes(tool))) return undefined;
    if (child.maxSteps !== requested.maxSteps || child.maxSteps < 1 || child.maxSteps > parent.maxSteps
      || child.plan.length > child.maxSteps
      || child.plan.filter((step) => step.tool === "model").length > maxModelCallsForRun(child)) return undefined;

    const expectedPlan = buildTaskPlan(goal.replace(/\bdelegate\b/gi, "").trim(), allowedTools);
    if (!expectedPlan.length || expectedPlan.length > MAX_AGENT_PLAN_STEPS || JSON.stringify(child.plan) !== JSON.stringify(expectedPlan)
      || (expectedPlan.some((step) => step.tool === "model")
        && (childConfiguration.chatProvider !== configuration.chatProvider || childConfiguration.chatTier !== configuration.chatTier))
      || child.state !== "completed" || child.step !== child.plan.length || hasUnresolvedRunOutcome(child)
      || !hasCompletePlanEvidence(child)) return undefined;

    const orderedResults = child.plan.map((step) => child.stepResults!.find((result) => result.stepId === step.id)!);
    details.push(`${goal} [${child.agentId}]\n${orderedResults.map((result) => `${result.tool}: ${result.text}`).join("\n")}`);
    for (const result of orderedResults) {
      sources.push(...result.sources);
      recordIds.push(...(result.recordIds ?? []));
    }
    assignments.push({ agentId: child.agentId, goal, allowedTools: [...allowedTools], maxSteps: child.maxSteps });
  }

  if (remaining.length) return undefined;
  return {
    assignments,
    detail: details.join("\n\n"),
    sources: sources.slice(0, 30),
    recordIds: [...new Set(recordIds)].slice(0, 100),
  };
}

function scheduleClaimsReceipt(job: ScheduleJob, run: AgentRun): boolean {
  const rootId = run.parentId || run.id;
  return job.lastQueuedRunId === rootId || !!job.occurrences?.some(receipt => receipt.runId === rootId);
}

/** Explicit identity wins; otherwise recover a canonical occurrence or a unique saved receipt. */
export function scheduleOwnerId(run: AgentRun, jobs: readonly ScheduleJob[], runs: readonly AgentRun[]): string | undefined {
  if (run.scheduleId) return run.scheduleId;
  const parent = run.parentId ? runs.find(item => item.id === run.parentId) : undefined;
  if (parent?.scheduleId) return parent.scheduleId;
  const rootId = run.parentId || run.id;
  const match = /^scheduled:(.+):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(rootId);
  if (match) {
    const due = Date.parse(match[2] + (match[3] || "") + match[4]);
    const local = Date.parse(match[2] + "Z");
    if (Number.isFinite(due) && Number.isFinite(local) && new Date(local).toISOString().slice(0, 19) === match[2]) return match[1];
  }
  const owners = jobs.filter(job => scheduleClaimsReceipt(job, run));
  return owners.length === 1 ? owners[0]?.id : undefined;
}

export function tickFleet(ws: Workspace, env: TickEnv): Workspace {
  const fleet = readFleet(ws);
  const at = env.now;
  if (ws.halted) return haltFleet(ws, at);
  const extra: AgentRun[] = [];
  // This pass is sequential, so later admissions must see earlier run outcomes
  // instead of repeatedly counting the unchanged workspace snapshot. Filtered
  // workers still consult every run from other targets before claiming a slot.
  const admissionRuns = [...(env.capacityRuns ?? fleet.runs)];
  const admissionWorkspace = { agents: fleet.agents, runs: admissionRuns };
  const admissionIndexById = new Map(admissionRuns.map((run, index) => [run.id, index]));
  let processed = 0;
  const runs = fleet.runs.map((run) => {
    const outcome = (() => {
      const ownerId = scheduleOwnerId(run, fleet.schedules, fleet.runs);
      const scheduled = fleet.schedules.find(job => job.id === ownerId);
      // Never execute a scheduled-looking or receipt-claimed run as ordinary browser work
      // when its owner cannot be resolved, including conflicting legacy receipts.
      if (!scheduled && (ownerId || run.id.startsWith("scheduled:") || run.parentId?.startsWith("scheduled:") || fleet.schedules.some(job => scheduleClaimsReceipt(job, run)))) return run;
      if (scheduled && (scheduled.executionTarget ?? "browser") !== (env.environment ?? "browser")) return run;
      if (!scheduled && run.executionTarget && run.executionTarget !== (env.environment ?? "browser")) return run;
      if (processed >= 4 || TERMINAL.has(run.state) || run.state === "paused" || run.state === "waiting_external") return run;
      if (hasUnresolvedRunOutcome(run)) return run;
      if (run.state === "waiting_approval" && !run.pendingApproval) return run;
      if (run.state === "waiting_approval" && run.pendingApproval?.state === "requested" && run.pendingApproval.expiresAt > at) return run;
      if (run.leaseUntil && run.leaseUntil > at && run.workerId && run.workerId !== env.workerId) return run;
      const agent = fleet.agents.find((item) => item.id === run.agentId);
      if (!agent || agent.archived) {
        processed += 1;
        const reason = agent ? "This bot was archived before the run could finish." : "The agent definition is gone.";
        event(fleet, run.id, at, "failed", reason);
        return finish(run, "failed", at, reason);
      }
      if (!agentRunCapacity(admissionWorkspace, agent.id, at, run.id).available
        || !fleetRunCapacity(admissionWorkspace, at, run.id).available) return run;
      processed += 1;
      // Legacy records acquire a snapshot before further execution. They never inherit a legacy grant.
      let claimed: AgentRun = { ...run, configuration: run.configuration ?? configurationOf(agent), approvedActions: [], state: "running", workerId: env.workerId, leaseUntil: new Date(Date.parse(at) + 30_000).toISOString(), updatedAt: at };
      const fail = (error: string, state: RunState = "failed") => {
        event(fleet, claimed.id, at, state, error);
        return finish(claimed, state, at, error);
      };
      const removedTool = claimed.plan.slice(claimed.step).find(step => !agent.tools.includes(step.tool));
      if (agent.projectId && !ws.projects.some(project => project.id === agent.projectId)) return fail("The scoped project is unavailable. No operation was dispatched.", "paused");
      if (removedTool && claimed.configuration?.tools.includes(removedTool.tool)) return fail(`The bot no longer permits ${removedTool.tool}. The removed capability was not used.`, "paused");
      if (claimed.plan.filter((step) => step.tool === "model").length > maxModelCallsForRun(claimed, agent.maxModelCalls)) return fail("The saved plan exceeds the agent's model-call limit. No model step was dispatched.");
      if (!validRunPlan(claimed, agent)) return fail("The saved plan is invalid or requests a capability this agent no longer has. Queue a reviewed replacement.");
      const currentConfiguration = configurationOf(agent);
      // A queued plan pins step order. Permission checks compare the capability set.
      const pinned = claimed.configuration!;
      const reorderedActivePlan = claimed.step > 0 && JSON.stringify(pinned.tools) !== JSON.stringify(currentConfiguration.tools);
      const reviewedConfiguration = { ...currentConfiguration, version: reorderedActivePlan ? pinned.version : currentConfiguration.version, tools: [...currentConfiguration.tools].sort() };
      if (JSON.stringify({ ...pinned, tools: [...pinned.tools].sort() }) !== JSON.stringify(reviewedConfiguration)) return fail("The agent configuration changed after this run was queued. Queue a new run with the reviewed configuration.");
      if (claimed.delegationScope && (agent.projectId !== claimed.delegationScope.projectId || (agent.memory === "on" && claimed.delegationScope.memory !== "on"))) return fail("The child agent's resource scope exceeds its delegation grant. Nothing was dispatched.");
      if (claimed.step >= claimed.plan.length) {
        if (!hasCompletePlanEvidence(claimed)) return fail("Execution ended without complete plan-bound tool evidence. The objective was not verified.");
        let verification: AgentRun["verification"] = { state: "unverified", detail: "Execution steps finished. The requested objective still needs verification." };
        if (env.verify) {
          try {
            const checked = env.verify(claimed);
            verification = { state: checked.met ? "verified" : "not_met", detail: checked.detail.slice(0, 500) };
          } catch { return fail("Objective verification failed. Tool results were retained; the objective was not marked verified."); }
        }
        event(fleet, claimed.id, at, verification.state === "not_met" ? "failed" : "completed", verification.detail);
        return finish({ ...claimed, verification }, verification.state === "not_met" ? "failed" : "completed", at, verification.state === "not_met" ? verification.detail : "");
      }
      if (claimed.step >= claimed.maxSteps) {
        claimed.completion = { execution: "budget_exhausted", objective: "unverified", evidence: (claimed.stepResults ?? []).map(result => result.id) };
        return fail(`The step limit was reached after ${claimed.step} of ${claimed.plan.length} planned steps. The run has unfinished work. Partial results were retained.`);
      }
      const step = claimed.plan[claimed.step]!;
      const tool = step.tool;
      if (tool === "model" && modelCallsUsedForRun(claimed) >= maxModelCallsForRun(claimed, agent.maxModelCalls)) {
        const used = modelCallsUsedForRun(claimed);
        claimed = {
          ...claimed,
          completion: { execution: "budget_exhausted", objective: "unverified", evidence: (claimed.stepResults ?? []).map((result) => result.id) },
          ...(claimed.persistent ? { persistent: { ...claimed.persistent, modelCallsUsed: used, pauseReason: "model_call_limit" as const, lastCheckpointAt: at } } : {}),
        };
        const error = "The saved model-call limit was reached before this step. No additional model call was started; review the unfinished task.";
        return fail(error, claimed.persistent ? "paused" : "failed");
      }
      if (step.dependsOn.some(id => !claimed.stepResults?.some(result => result.stepId === id))) return fail("A required step result is missing. This step was not dispatched.");
      const dependent = step.inputFrom && claimed.stepResults?.find(result => result.stepId === step.inputFrom!.stepId);
      const stepQuery = step.inputFrom ? (step.inputFrom.field === "recordIds" ? dependent?.recordIds?.join(" ") : dependent?.text) : claimed.goal;
      if (!stepQuery || (step.inputFrom && !step.dependsOn.includes(step.inputFrom.stepId))) return fail("A required step result is missing. The dependent operation was not dispatched.");
      if (tool === "browser" && !destinationFor(claimed, step)) return fail("Choose one explicit http(s) destination before requesting browser approval. No page was opened.", (step.input?.url ?? claimed.goal).split(/\s+/).some(part => HTTP.test(part)) ? "failed" : "waiting_external");
      const requiresReview = tool === "browser" || tool === "gmail_read" || tool === "gmail_send" || tool === "model" || (agent.approval === "ask" && tool !== "delegate");
      if (requiresReview) {
        const grant = claimed.pendingApproval;
        if (!grant || grant.state !== "granted" || grant.expiresAt <= at || grant.binding !== actionBinding(claimed, agent, step)) {
          const requested = requestApproval(claimed, agent, step, at);
          event(fleet, claimed.id, at, "approval_requested", `${tool}: ${requested.pendingApproval!.destination}. Nothing was dispatched.`);
          return requested;
        }
      }
      if (tool === "delegate") {
        if (claimed.depth >= 1) return fail("Delegated runs cannot delegate again.");
        const kids = [...fleet.runs, ...extra].filter((item) => item.parentId === claimed.id);
        if (kids.length === 0) {
          const goals = delegationGoals(claimed.goal, maxDelegatedChildrenForRun(claimed));
          if (claimed.delegations !== undefined && claimed.delegations.length !== goals.length) return fail("The saved delegation assignments do not match the expected child set.");
          const childTools = agent.tools.filter(item => item !== "delegate");
          if (!childTools.length) return fail("Delegation has no permitted child capability. Choose a read or analysis tool before queueing.");
          if (fleet.runs.length + extra.length + goals.length > 200) return fail("Delegation would exceed the saved run limit. Export and clear finished history before queueing a replacement.");
          const children: AgentRun[] = [];
          for (const [index, part] of goals.entries()) {
            const assignment = claimed.delegations?.[index];
            const specialist = assignment ? fleet.agents.find(item => item.id === assignment.agentId) : selectDelegatedAgent(fleet.agents, agent, part);
            if (!specialist || specialist.archived || specialist.projectId !== agent.projectId || (agent.memory === "off" && specialist.memory === "on") || (assignment && assignment.goal !== part)) return fail("The assigned specialist or its scope changed before dispatch.");
            const allowedTools = specialist.tools.filter(tool => tool !== "delegate" && agent.tools.includes(tool) && (!assignment || assignment.allowedTools.includes(tool)));
            const plan = buildTaskPlan(part.replace(/\bdelegate\b/gi, "").trim(), allowedTools);
            if (plan.length > MAX_AGENT_PLAN_STEPS) return fail(`This delegated task requires more than ${MAX_AGENT_PLAN_STEPS} tool steps. Narrow the assignment; no child runs were created.`);
            if (!plan.length || explicitGoalTools(part).some(tool => tool !== "delegate" && !allowedTools.includes(tool))) return fail("The specialist lacks the required capability within the parent's authorization.");
            if (plan.filter((step) => step.tool === "model").length > specialist.maxModelCalls) return fail("The specialist's saved model-call limit does not cover this delegated plan.");
            if (plan.some(step => step.tool === "model") && (specialist.chatProvider !== agent.chatProvider || specialist.chatTier !== agent.chatTier)) return fail("The specialist does not use the reviewed model route.");
            const child: AgentRun = {
              ...claimed, id: nid("run"), parentId: claimed.id, depth: 1, goal: part, state: "queued", step: 0,
              agentId: specialist.id, agentVersion: specialist.version, configuration: configurationOf(specialist), definition: snapshotDefinition(specialist),
              maxSteps: Math.min(specialist.maxSteps, claimed.maxSteps, assignment?.maxSteps ?? claimed.maxSteps),
              delegationScope: { tools: allowedTools, projectId: agent.projectId, memory: agent.memory },
              workerId: null, leaseUntil: null, result: "", error: "", createdAt: at, updatedAt: at,
              approvedActions: [], pendingApproval: undefined, approvalHistory: [], stepResults: [],
              verification: { state: "unverified", detail: "The delegated objective has not been verified." },
              delegations: undefined,
              plan,
            };
            children.push(child);
          }
          extra.push(...children);
          for (const child of children) {
            event(fleet, child.id, at, "task_created", "Delegated within the parent capability and project scope. No parent approval was inherited.");
          }
          event(fleet, claimed.id, at, "plan_generated", JSON.stringify(goals));
          event(fleet, claimed.id, at, "delegated", `Delegated ${goals.length} child runs with the parent's capability ceiling.`);
          return {
            ...claimed,
            delegations: children.map((child) => ({
              agentId: child.agentId,
              goal: child.goal,
              allowedTools: [...(child.delegationScope?.tools ?? [])],
              maxSteps: child.maxSteps,
            })),
          };
        }
        if (kids.some(item => !TERMINAL.has(item.state))) return claimed;
        if (kids.some(child => child.state !== "completed")) return fail(kids.map(child => `${child.id}: ${child.state}`).join(", "), kids.every(child => child.state === "canceled") ? "canceled" : "failed");
        const delegated = validatedDelegatedEvidence(claimed, kids);
        if (!delegated) return fail("Delegated results did not match the expected child assignments or complete plan-bound evidence. The child outputs were not accepted.");
        const withAssignments = { ...claimed, delegations: delegated.assignments };
        event(fleet, claimed.id, at, "tool_result", delegated.detail);
        return recordStep(withAssignments, step, at, delegated.detail, delegated.sources, false, undefined, delegated.recordIds);
      }
      if (LOCAL.has(tool)) {
        const local = tool as LocalTool;
        const scope = {
          ...ws,
          projects: agent.projectId ? ws.projects.filter(project => project.id === agent.projectId) : ws.projects,
          chats: (agent.projectId ? ws.chats.filter(chat => chat.projectId === agent.projectId) : ws.chats).filter(chat => !chat.temporary && !chat.archived),
          memories: agent.memory === "on" ? ws.memories.filter(note => note.scope === "global" || (note.scope === "project" && !!agent.projectId && note.projectId === agent.projectId)) : [],
        };
        claimed = consumeApproval(claimed, at);
        const executed = runLocalPlan(scope, [{ id: local, tool: local, query: stepQuery }], { autonomy: agent.approval, halted: ws.halted, tokens: requiresReview ? { [local]: `approve:${local}` } : {} });
        const detail = executed.lines.join(" ");
        if (!executed.ok) return fail(detail);
        event(fleet, claimed.id, at, "tool_result", detail);
        return recordStep(claimed, step, at, detail, [], false, undefined, executed.results.flatMap(result => result.records.map(record => record.id)));
      }
      // Exception boundaries are per operation: another queued run still receives its turn.
      if (tool === "web_search") {
        if (!env.search) return fail("No search provider is configured. Nothing was searched and no citations were created.", "waiting_external");
        claimed = consumeApproval(claimed, at);
        try {
          const result = env.search(stepQuery);
          if (!result.ok) return fail(result.error || "Search failed. No successful result was recorded.", "waiting_external");
          const sources = result.citations.slice(0, 30).map((item, index) => ({ id: item.id ?? `${claimed.id}:${step.id}:source-${index + 1}`, title: item.title.slice(0, 300), url: item.url.slice(0, 2000), ...(item.excerpt ? { excerpt: item.excerpt.slice(0, 2000) } : {}) }));
          const detail = sources.length ? sources.map(item => `${item.title} ${item.url}${item.excerpt ? `\n${item.excerpt}` : ""}`).join("\n\n") : "Search completed with no matching sources.";
          event(fleet, claimed.id, at, "tool_result", detail);
          return recordStep(claimed, step, at, detail, sources, sources.length === 0);
        } catch { return fail("The search adapter threw an exception. No search result was confirmed; other runs can continue."); }
      }
      if (tool === "browser") {
        if (!env.browser) return fail("No browser driver is attached. No page was opened.", "waiting_external");
        const url = destinationFor(claimed, step);
        claimed = consumeApproval(claimed, at);
        try {
          const opened = env.browser(url, { goal: stepQuery, capability: "read_page" });
          const evidenceId = `${claimed.id}:${step.id}`;
          fleet.browserSessions.unshift({ id: nid("tab"), runId: claimed.id, url, title: opened.ok ? opened.title : "", status: opened.ok ? "open" : "failed", lastAction: opened.ok ? "Read the page. No page interaction was requested. Extraction is retained with the run." : opened.error, excerpt: opened.ok ? opened.excerpt.slice(0, 500) : "", excerptTruncated: opened.ok && opened.excerpt.length > 500, evidenceId: opened.ok ? evidenceId : undefined, updatedAt: at });
          if (!opened.ok) return fail(opened.error);
          const detail = `${opened.title} ${url}\n${opened.excerpt}`;
          event(fleet, claimed.id, at, "tool_result", detail);
          return recordStep(claimed, step, at, detail, [{ id: evidenceId, title: opened.title, url }]);
        } catch { claimed = { ...claimed, stopDispatchOutcome: "outcome_unknown", externalOperation: { id: claimed.id + ":" + step.id, stepId: step.id, state: "unknown", startedAt: at } }; return fail("The browser adapter threw after dispatch. Its outcome is unknown; inspect the browser before starting a replacement run."); }
      }
      const request: FleetExternalRequest = { runId: claimed.id, stepId: step.id, goal: claimed.goal, instructions: agent.instructions, projectId: agent.projectId, taskId: claimed.parentId ?? claimed.id, provider: agent.chatProvider ?? null, modelTier: agent.chatTier ?? null, results: claimed.stepResults ?? [], input: step.input };
      if (tool === "gmail_read" || tool === "gmail_send") {
        if (!env.gmail) return fail("No Gmail execution adapter is attached to this worker. Nothing was read or sent.", "waiting_external");
        if (!step.input?.accountId) return fail("Select the exact Gmail account for this operation. Nothing was read or sent.");
        if (tool === "gmail_send" && (!step.input.recipients?.length || step.input.recipients.some(recipient => !EMAIL.test(recipient)) || !step.input.body?.trim())) return fail("Review valid recipients and the exact message before sending. Nothing was sent.");
        claimed = consumeApproval(claimed, at);
        try {
          const outcome = env.gmail({ ...request, action: tool, accountId: step.input.accountId });
          if (!outcome.ok) {
            if (adapterOutcomeUnknown(outcome)) {
              claimed = preserveUnknownAdapterOutcome(claimed, step, at);
              return fail(`${adapterFailureError(outcome, "The Gmail adapter did not confirm the operation.")} Reconcile its outcome before another attempt.`);
            }
            return fail(adapterFailureError(outcome, "The Gmail adapter refused the operation before dispatch."));
          }
          if (typeof outcome.accountId !== "string" || outcome.accountId !== step.input.accountId
            || typeof outcome.operationId !== "string" || !outcome.operationId.trim()
            || typeof outcome.text !== "string" || !outcome.text.trim()) {
            claimed = preserveUnknownAdapterOutcome(claimed, step, at);
            return fail("The Gmail adapter returned an invalid account or operation receipt. Reconcile its outcome before another attempt.");
          }
          event(fleet, claimed.id, at, "tool_result", outcome.text);
          return recordStep(claimed, step, at, outcome.text, [], false, { accountId: outcome.accountId, operationId: outcome.operationId });
        } catch {
          claimed = preserveUnknownAdapterOutcome(claimed, step, at);
          return fail("The Gmail adapter threw after dispatch. Its outcome is unknown; reconcile the selected mailbox before another attempt.");
        }
      }
      if (!env.model) return fail("This worker does not call a model without an attached adapter. Nothing was sent.", "waiting_external");
      if (!request.provider) return fail("Select a provider for this agent before model execution. Nothing was sent.");
      claimed = consumeApproval(claimed, at);
      try {
        const outcome = env.model(request);
        if (!outcome.ok) {
          if (adapterOutcomeUnknown(outcome)) {
            claimed = preserveUnknownAdapterOutcome(claimed, step, at);
            return fail(`${adapterFailureError(outcome, "The model adapter did not confirm a usable result.")} Reconcile its outcome before another attempt.`);
          }
          return fail(adapterFailureError(outcome, "The model adapter refused the operation before dispatch."));
        }
        if (typeof outcome.provider !== "string" || outcome.provider !== request.provider
          || typeof outcome.model !== "string" || !outcome.model.trim()
          || typeof outcome.text !== "string" || !outcome.text.trim()) {
          claimed = preserveUnknownAdapterOutcome(claimed, step, at);
          return fail("The model adapter returned an invalid answer or provider receipt. Reconcile its outcome before another attempt; no fallback was accepted.");
        }
        event(fleet, claimed.id, at, "tool_result", `${outcome.provider} · ${outcome.model}: ${outcome.text}`);
        return recordStep(claimed, step, at, outcome.text, [], false, { provider: outcome.provider, model: outcome.model });
      } catch {
        claimed = preserveUnknownAdapterOutcome(claimed, step, at);
        return fail("The model adapter threw after dispatch. A billable outcome may be unknown; inspect the provider receipt before retrying.");
      }
    })();
    const admissionIndex = admissionIndexById.get(run.id);
    if (admissionIndex === undefined) {
      admissionIndexById.set(run.id, admissionRuns.length);
      admissionRuns.push(outcome);
    } else {
      admissionRuns[admissionIndex] = outcome;
    }
    return outcome;
  });
  let chats = ws.chats;
  let scheduleChanged = false;
  const schedules = fleet.schedules.map(job => {
    const occurrences = (job.occurrences ?? []).map((occurrence) => {
      const outcome = runs.find((run) => run.id === occurrence.runId);
      if (!outcome) return occurrence;
      let next = occurrence;
      if (outcome.state !== occurrence.state || outcome.updatedAt !== occurrence.updatedAt) {
        next = { ...occurrence, state: outcome.state, updatedAt: outcome.updatedAt, detail: (outcome.error || outcome.result).slice(0, 500) };
        scheduleChanged = true;
      }
      if (job.resultDelivery !== "conversation" || outcome.state !== "completed" || next.deliveredAt || next.deliveryError) return next;
      scheduleChanged = true;
      const chat = chats.find((item) => item.id === next.destinationChatId && item.id === job.chatId && !item.archived && !item.temporary);
      if (!chat) return { ...next, deliveryError: "The original conversation is unavailable or changed. The result remains in Runs." };
      const messageId = "scheduled-result:" + next.id;
      if (!chat.messages.some((message) => message.id === messageId)) {
        chats = chats.map((item) => item.id === chat.id ? { ...item, messages: [...item.messages, {
          id: messageId, at, role: "assistant" as const, content: outcome.result || "The scheduled task completed without text output.",
          provider: "Local workflow", model: "scheduled result",
        }] } : item);
      }
      return { ...next, deliveredAt: at };
    });
    job = { ...job, occurrences };
    if (!job.lastQueuedRunId) return job;
    const run = runs.find(item => item.id === job.lastQueuedRunId);
    if (!run || !TERMINAL.has(run.state)) return job;
    const completed = run.state === "completed";
    const lastStatus = completed ? "ran" as const : "failed" as const;
    const lastRunAt = completed ? run.updatedAt : job.lastRunAt;
    const lastVerification = run.verification?.state ?? (completed ? "unverified" as const : "not_met" as const);
    const lastExecutionError = completed ? "" : run.error || run.state;
    // A terminal outcome describes the previous occurrence, not whether the
    // next occurrence was admitted. Keep the two receipts independent.
    const admissionError = job.lastAdmissionError ?? (job.lastError !== job.lastExecutionError ? job.lastError : "");
    const lastError = admissionError || lastExecutionError;
    if (job.lastStatus === lastStatus && job.lastRunAt === lastRunAt && job.lastVerification === lastVerification &&
      job.lastExecutionError === lastExecutionError && job.lastError === lastError) return job;
    scheduleChanged = true;
    return { ...job, lastStatus, lastRunAt, lastVerification, lastExecutionError, lastError };
  });
  if (!processed && !extra.length && !scheduleChanged) return ws;
  return withFleet({ ...ws, chats }, { ...fleet, schedules, runs: [...extra, ...runs] });
}

export function scheduleExecutionStatus(job: ScheduleJob, now = new Date().toISOString()): string {
  if (!job.enabled) return "Disabled";
  const target = job.executionTarget || "browser";
  if (target === "browser") return "Enabled · requires this app open and synchronized";
  const heartbeat = Date.parse(job.workerHeartbeatAt || "");
  return Number.isFinite(heartbeat) && Date.parse(now) - heartbeat < 120_000 ? `Enabled · worker ${job.workerId || target} recently checked` : `Enabled · no recent ${target} heartbeat; execution availability is unverified`;
}

export function setSchedulePolicy(ws: Workspace, id: string, policy: {
  missedPolicy?: NonNullable<ScheduleJob["missedPolicy"]>;
  overlapPolicy?: NonNullable<ScheduleJob["overlapPolicy"]>;
  resultDelivery?: NonNullable<ScheduleJob["resultDelivery"]>;
}): Workspace {
  if (ws.halted) return ws;
  return { ...ws, schedules: ws.schedules.map((job) => job.id === id ? { ...job,
    ...(policy.missedPolicy && ["once", "skip", "review"].includes(policy.missedPolicy) ? { missedPolicy: policy.missedPolicy } : {}),
    ...(policy.overlapPolicy && ["wait", "skip", "parallel"].includes(policy.overlapPolicy) ? { overlapPolicy: policy.overlapPolicy } : {}),
    ...(policy.resultDelivery && ["runs", "conversation"].includes(policy.resultDelivery) ? { resultDelivery: policy.resultDelivery, occurrences: job.occurrences?.map((occurrence) => ({ ...occurrence, deliveryError: undefined })) } : {}),
  } : job) };
}

export function configureSchedulePolicy(ws: Workspace, id: string, policy: { timing?: ScheduleTiming; missedPolicy?: MissedSchedulePolicy }): Workspace {
  return { ...ws, schedules: ws.schedules.map(job => job.id === id ? { ...job, ...policy } : job) };
}

export function reviewMissedSchedule(ws: Workspace, id: string, runLatest: boolean, now = stamp()): Workspace {
  if (ws.halted) return ws;
  return { ...ws, schedules: ws.schedules.map(job => {
    if (job.id !== id || !job.recoveryPending) return job;
    if (job.clockHour != null && !clockZone(job.timeZone).ok) return { ...job, enabled: false, lastAdmissionError: "Enter a valid time zone.", lastError: "Enter a valid time zone." };
    const latest = scheduleOccurrences({ ...job, missedPolicy: runLatest ? "latest" : "skip" }, now);
    const nextRunAt = runLatest ? latest.occurrences[0] ?? latest.nextRunAt : latest.nextRunAt;
    return { ...job, enabled: true, recoveryPending: false, lastAdmissionError: "", lastError: "", nextRunAt, recoveryApprovalFor: runLatest ? nextRunAt : undefined };
  }) };
}

/** Per-pass admission events, not historical execution outcomes. */
export type ScheduleAdmissionOutcome = "queued" | "reconciled" | "rejected" | "deferred" | "review" | "skipped";
export function runDueSchedules(ws: Workspace, now: string, environment: NonNullable<ScheduleJob["executionTarget"]> = "browser", report?: (outcome: ScheduleAdmissionOutcome) => void): Workspace {
  const nowMs = Date.parse(now);
  const dueForTarget = (job: ScheduleJob) => job.enabled && (job.executionTarget ?? "browser") === environment &&
    (!Number.isFinite(Date.parse(job.nextRunAt)) || Date.parse(job.nextRunAt) <= nowMs);
  if (ws.halted || !Number.isFinite(nowMs) || !ws.schedules.some(dueForTarget)) return ws;
  let next = ws;
  const jobs = ws.schedules.map(job => {
    if (!dueForTarget(job)) return job;
    if (!Number.isFinite(Date.parse(job.nextRunAt))) {
      report?.("rejected");
      return { ...job, enabled: false, lastAttemptAt: now, lastAdmissionError: "The schedule has an invalid due time. Nothing was queued.", lastError: "The schedule has an invalid due time. Nothing was queued." };
    }
    if (job.chatId && !next.chats.some(chat => chat.id === job.chatId && !chat.temporary && !chat.archived)) {
      report?.("rejected");
      return { ...job, enabled: false, lastAttemptAt: now, lastAdmissionError: "The scheduled conversation is unavailable.", lastError: "The scheduled conversation is unavailable." };
    }
    const agent = next.agents.find(item => item.id === job.agentId && !item.archived);
    if (!agent) {
      report?.("rejected");
      return { ...job, enabled: false, lastAttemptAt: now, lastAdmissionError: "That agent is not on this device. Nothing was queued.", lastError: "That agent is not on this device. Nothing was queued." };
    }
    if (job.clockHour != null && !clockZone(job.timeZone).ok) {
      report?.("rejected");
      return { ...job, enabled: false, lastAttemptAt: now, lastAdmissionError: "Enter a valid time zone.", lastError: "Enter a valid time zone." };
    }
    let recovery: ReturnType<typeof scheduleOccurrences>;
    try {
      recovery = scheduleOccurrences(job.recoveryApprovalFor === job.nextRunAt ? { ...job, missedPolicy: "latest" } : job, now);
    } catch {
      report?.("rejected");
      return { ...job, enabled: false, lastAttemptAt: now, lastAdmissionError: "The next schedule occurrence is invalid. Nothing was queued.", lastError: "The next schedule occurrence is invalid. Nothing was queued." };
    }
    if (recovery.needsReview) {
      report?.("review");
      return { ...job, enabled: false, recoveryPending: true, missedOccurrences: recovery.missed, lastAttemptAt: now, lastAdmissionError: "This schedule missed its time. Review the missed occurrence before resuming.", lastError: "This schedule missed its time. Review the missed occurrence before resuming." };
    }
    const occurrences = [...(job.occurrences ?? [])];
    const recoveredIds = new Set(recovery.occurrences.map(due => "scheduled:" + job.id + ":" + due));
    // Recover legacy ownership even after the display receipt and cursor moved on.
    const belongsToSchedule = (run: AgentRun) => scheduleOwnerId(run, next.schedules, next.runs) === job.id;
    // Ambiguous receipt ownership cannot authorize another dispatch for either affected schedule.
    if (next.runs.some(run => scheduleClaimsReceipt(job, run) && !scheduleOwnerId(run, next.schedules, next.runs) && (!TERMINAL.has(run.state) || hasUnresolvedRunOutcome(run)))) {
      report?.("review");
      return { ...job, lastAdmissionError: "Saved occurrence ownership is ambiguous. Review its run before continuing.", lastError: "Saved occurrence ownership is ambiguous. Review its run before continuing.", lastAttemptAt: now };
    }
    // An active child keeps its occurrence occupied, without counting twice.
    const active = new Set(next.runs.filter(run => belongsToSchedule(run) && !TERMINAL.has(run.state)).map(run => run.parentId || run.id));
    if (next.runs.some(run => belongsToSchedule(run) && hasUnresolvedRunOutcome(run))) {
      report?.("review");
      return { ...job, lastAdmissionError: "A previous scheduled action has an unresolved outcome. Review its saved run before continuing.", lastError: "A previous scheduled action has an unresolved outcome. Review its saved run before continuing.", lastAttemptAt: now };
    }
    const replay = next.runs.some(run => recoveredIds.has(run.id));
    const skipOverlap = active.size > 0 && job.overlapPolicy === "skip" && !replay;
    if (skipOverlap || !recovery.occurrences.length) {
      report?.("skipped");
      occurrences.push({ id: job.id + ":" + job.nextRunAt, dueAt: job.nextRunAt, updatedAt: now, state: "skipped", detail: "Skipped by schedule policy.", missedCount: recovery.missed });
      return { ...job, nextRunAt: recovery.nextRunAt, lastAttemptAt: now, lastAdmissionError: "", lastError: "", missedOccurrences: recovery.missed, skippedCount: (job.skippedCount ?? 0) + Math.max(1, recovery.missed + 1), occurrences: occurrences.slice(-100) };
    }
    let lastQueuedRunId = job.lastQueuedRunId;
    const maxParallel = typeof job.maxParallel === "number" && Number.isFinite(job.maxParallel) ? Math.min(4, Math.max(1, Math.floor(job.maxParallel))) : 2;
    const capacity = job.overlapPolicy === "parallel" ? maxParallel : 1;
    let activeCount = active.size;
    // Persist every admitted occurrence together with the first unadmitted due
    // timestamp, including partial batches and idempotent receipt reconciliation.
    const progress = (nextRunAt: string, lastError: string, enabled = job.enabled): ScheduleJob => ({
      ...job, enabled, occurrences: occurrences.slice(-100), nextRunAt,
      recoveryPending: false, recoveryApprovalFor: job.recoveryApprovalFor === nextRunAt ? job.recoveryApprovalFor : undefined,
      missedOccurrences: recovery.missed, lastAttemptAt: now, lastQueuedRunId, lastAdmissionError: lastError, lastError,
    });
    for (const occurrence of recovery.occurrences) {
      const occurrenceId = "scheduled:" + job.id + ":" + occurrence;
      const existing = next.runs.find(run => run.id === occurrenceId);
      if (existing && (existing.parentId || !belongsToSchedule(existing))) {
        report?.("review");
        return progress(occurrence, "Saved occurrence identity conflicts with this schedule. Review its run before continuing.");
      }
      // An already admitted run may need its receipt repaired even at capacity.
      if (!existing && activeCount >= capacity) {
        report?.("deferred");
        return progress(occurrence, "Waiting for the previous scheduled run.");
      }
      const queued = existing ? { ok: true as const, ws: next, run: existing } : enqueueRun(next, agent.id, job.instruction || job.name, now, null, 0, occurrenceId);
      if (!queued.ok) {
        // Retain the storage safety limit and every existing receipt. Full history
        // is backpressure, not grounds for permanently disabling a recurring job.
        const historyFull = queued.error === "Too many runs are stored on this device.";
        report?.(historyFull ? "deferred" : "rejected");
        return progress(occurrence, historyFull ? "Saved run history is full. Export and explicitly clear finished history to resume; the next occurrence remains pending." : queued.error, historyFull);
      }
      report?.(existing ? "reconciled" : "queued");
      if (!existing) activeCount++;
      next = existing ? queued.ws : { ...queued.ws, runs: queued.ws.runs.map(run => run.id === queued.run.id ? { ...run, chatId: job.chatId, scheduleId: job.id } : run) };
      lastQueuedRunId = queued.run.id;
      if (!occurrences.some((entry) => entry.runId === queued.run.id)) occurrences.push({
        id: occurrenceId, runId: queued.run.id, dueAt: occurrence, state: queued.run.state, updatedAt: queued.run.updatedAt,
        detail: "", missedCount: recovery.missed, destinationChatId: job.chatId,
      });
    }
    return progress(recovery.nextRunAt, "");
  });
  return { ...next, schedules: jobs };
}

export type FleetModelRequest = {
  operationId: string;
  runId: string;
  agentId: string;
  agentVersion: number;
  provider: string;
  tier: ModelTier | null;
  goal: string;
  instructions: string;
  knowledge: string;
  notes: { id: string; text: string }[];
  maxCalls: 1;
  approvalId: string;
};

/** A server must persist this claim before making the single permitted provider call. */
export function claimFleetModelStep(ws: Workspace, runId: string, operationId: string, now: string): { ok: true; ws: Workspace; request: FleetModelRequest } | { ok: false; error: string } {
  const run = ws.runs.find((item) => item.id === runId);
  const agent = run && ws.agents.find((item) => item.id === run.agentId && !item.archived);
  if (ws.halted || !run || !agent) return { ok: false, error: "The run is unavailable or stopped." };
  const step = run.plan[run.step];
  if (run.step >= run.maxSteps || !["queued", "waiting_external"].includes(run.state) || step?.tool !== "model" || !agent.tools.includes("model")) return { ok: false, error: "This run has no permitted model step." };
  if (run.configuration && JSON.stringify(run.configuration) !== JSON.stringify(configurationOf(agent))) return { ok: false, error: "The reviewed agent configuration changed before execution." };
  if (run.modelOperation?.state === "reconciled_dispatched") return { ok: false, error: "This operation was reconciled as dispatched without a usable result. It cannot be repeated; queue a new run for another reviewed call." };
  if (run.modelOperation && !["completed", "reconciled_not_sent"].includes(run.modelOperation.state)) return { ok: false, error: "This model operation already started. Reconcile its outcome before creating new work." };
  if (hasUnresolvedRunOutcome(run)) return { ok: false, error: "An earlier dispatch outcome is unresolved. Reconcile it before creating new work." };
  const modelLimit = maxModelCallsForRun(run, agent.maxModelCalls);
  if (run.plan.filter((item) => item.tool === "model").length > modelLimit) return { ok: false, error: "The saved plan exceeds the agent's model-call limit. Review a replacement plan before dispatch." };
  if (modelCallsUsedForRun(run) >= modelLimit) return { ok: false, error: "The saved model-call limit is exhausted. No model operation was claimed." };
  const capacity = agentRunCapacity(ws, agent.id, now, run.id);
  if (!capacity.available) return { ok: false, error: `Agent concurrent-run limit reached (${capacity.active}/${capacity.limit}). Wait for an active run to finish.` };
  const workspaceCapacity = fleetRunCapacity(ws, now, run.id);
  if (!workspaceCapacity.available) return { ok: false, error: `Workspace active-run limit reached (${workspaceCapacity.active}/${workspaceCapacity.limit}). No model operation was claimed; retry after a slot opens.` };
  if (!run.execution?.provider || !run.agentVersion || run.agentVersion !== agent.version) return { ok: false, error: "Review the agent provider and revision before starting its model step." };
  const grant = run.pendingApproval;
  if (!grant || grant.tool !== "model" || grant.stepId !== step.id || grant.state !== "granted" || !Number.isFinite(Date.parse(grant.expiresAt)) || Date.parse(grant.expiresAt) <= Date.parse(now) || grant.binding !== actionBinding(run, agent, step)) {
    return { ok: false, error: "The exact model-step approval is missing, expired, or no longer matches this run. Review it again; nothing was sent." };
  }
  const request: FleetModelRequest = { operationId, runId, agentId: run.agentId, agentVersion: run.agentVersion, provider: run.execution.provider, tier: run.execution.tier, goal: run.goal, instructions: run.execution.instructions, knowledge: run.execution.knowledge, notes: agent.memory === "on" && run.execution.memory === "on" ? ws.memories.filter((note) => !note.archived && (note.scope === "global" || note.scope === "project" && !!run.execution?.projectId && note.projectId === run.execution.projectId)).slice(0, 12).map(({ id, text }) => ({ id, text })) : [], maxCalls: 1, approvalId: grant.id };
  const consumed = consumeApproval(run, now);
  return { ok: true, request, ws: { ...ws, runs: ws.runs.map((item) => item.id === runId ? { ...consumed, state: "waiting_external" as const, modelOperation: { id: operationId, state: "claimed" as const, provider: request.provider, approvalId: grant.id }, updatedAt: now, error: "Model operation accepted; awaiting its verified result." } : item) } };
}

export function completeFleetModelStep(ws: Workspace, request: FleetModelRequest, outcome: { ok: boolean; text?: string; error?: string; provider: string; model?: string; dispatched?: boolean; dispatchUnknown?: boolean }, now: string): Workspace {
  return { ...ws, runs: ws.runs.map((run) => {
    if (run.id !== request.runId || run.modelOperation?.id !== request.operationId || run.modelOperation.state !== "claimed") return run;
    const confirmedNotSent = outcome.dispatched === false && !outcome.ok && outcome.dispatchUnknown !== true;
    if (ws.halted || run.state === "canceled") {
      if (outcome.ok && outcome.dispatched === true && outcome.dispatchUnknown !== true && outcome.provider === request.provider && outcome.text?.trim()) {
        const updated = recordStep(run, run.plan[run.step]!, now, outcome.text, [], false, { provider: outcome.provider, model: outcome.model, operationId: request.operationId });
        return { ...updated, state: "canceled" as const, stopDispatchOutcome: "confirmed_result" as const, modelOperation: { ...run.modelOperation, state: "completed" as const, model: outcome.model },
          error: "Stopped. The provider had already returned this result. No further steps ran." };
      }
      return { ...run, stopDispatchOutcome: confirmedNotSent ? (run.stepResults?.length ? "confirmed_result" as const : "not_dispatched" as const) : "outcome_unknown" as const, modelOperation: confirmedNotSent ? undefined : { ...run.modelOperation, state: "uncertain" as const },
        error: confirmedNotSent ? "Stopped before dispatch." : outcome.error || "Stopped while a provider outcome was pending; no new work started." };
    }
    // A receipt can arrive after an owner paused this exact run. Preserve the
    // latest pause while settling the operation, rather than queueing new work.
    const paused = run.state === "paused";
    if (!outcome.ok || outcome.dispatched !== true || outcome.dispatchUnknown === true || outcome.provider !== request.provider || !outcome.text?.trim()) return { ...run, modelOperation: confirmedNotSent ? undefined : { ...run.modelOperation, state: "uncertain" as const }, state: paused ? "paused" as const : "waiting_external" as const, updatedAt: now, error: outcome.error || "The requested provider result could not be verified. It was not retried." };
    const updated = recordStep(run, run.plan[run.step]!, now, outcome.text, [], false, { provider: outcome.provider, model: outcome.model, operationId: request.operationId });
    return { ...updated, state: paused ? "paused" as const : "queued" as const, error: "", updatedAt: now, modelOperation: { ...run.modelOperation, state: "completed" as const, model: outcome.model } };
  }) };
}

export const FLEET_MODEL_RECONCILIATION_DELAY_MS = 2 * 60_000;
export type FleetModelResolution = "confirmed_not_sent" | "confirmed_dispatched_no_result";
export type FleetModelDispatchEvidence = { outcome: string; dispatched: boolean };

/** Resolve an owner-checked claim; a later final receipt can conservatively supersede a stale not-sent decision. */
export function reconcileFleetModelOperation(
  ws: Workspace,
  runId: string,
  operationId: string,
  disposition: FleetModelResolution,
  now = stamp(),
  dispatchEvidence?: FleetModelDispatchEvidence,
): { ok: true; workspace: Workspace; run: AgentRun; message: string } | { ok: false; error: string } {
  if (!runId.trim() || runId.length > 200 || !operationId.trim() || operationId.length > 240
    || !["confirmed_not_sent", "confirmed_dispatched_no_result"].includes(disposition)) {
    return { ok: false, error: "Select a saved run, exact model operation and supported reconciliation outcome." };
  }
  const atMs = Date.parse(now);
  if (!Number.isFinite(atMs)) return { ok: false, error: "The reconciliation timestamp is invalid. No run state changed." };
  const fleet = readFleet(ws);
  const run = fleet.runs.find(item => item.id === runId);
  if (!run) return { ok: false, error: "This run is not saved for the signed-in owner." };
  const operation = run.modelOperation;
  if (!operation || operation.id !== operationId) {
    return { ok: false, error: "The exact model operation is no longer unresolved. Refresh the run before making another choice." };
  }
  if (dispatchEvidence && (dispatchEvidence.outcome === "completed" && !dispatchEvidence.dispatched
    || dispatchEvidence.outcome === "rejected_before_dispatch" && dispatchEvidence.dispatched)) {
    return { ok: false, error: "The saved provider receipt contradicts its dispatch flag. Keep the operation fenced and inspect the usage ledger." };
  }
  const lateDispatchCorrection = operation.state === "reconciled_not_sent" && dispatchEvidence?.dispatched === true;
  const finalNotSentConflictsWithDispatched = operation.state === "reconciled_dispatched"
    && dispatchEvidence?.outcome === "rejected_before_dispatch" && dispatchEvidence.dispatched === false;
  if (finalNotSentConflictsWithDispatched) {
    return { ok: false, error: "The saved pre-dispatch receipt contradicts the already dispatched resolution. Keep the run closed and inspect the usage ledger." };
  }
  if (operation.state === "reconciled_not_sent" || operation.state === "reconciled_dispatched") {
    if (!lateDispatchCorrection) {
      const reconciliation = operation.reconciliation;
      if (!reconciliation) return { ok: false, error: "This model reconciliation is missing its saved outcome evidence." };
      if (reconciliation.disposition !== disposition) return { ok: false, error: "This model operation was already reconciled with a different outcome." };
      const detail = `${operationId} · ${reconciliation.disposition}`;
      const existingEvent = fleet.runEvents.find(item => item.runId === run.id && item.kind === "model_outcome_reconciled"
        && item.detail === detail && item.at === reconciliation.at);
      if (existingEvent) return { ok: true, workspace: ws, run, message: "This exact model operation was already reconciled. No provider call was started." };
      const runEvent: RunEvent = { id: `model-reconciliation-${operationId}-${reconciliation.disposition}`, runId: run.id, at: reconciliation.at, kind: "model_outcome_reconciled", detail };
      const runEvents = [runEvent, ...fleet.runEvents.filter(item => item.id !== runEvent.id)].slice(0, 400);
      const workspace = withFleet(ws, { ...fleet, runEvents });
      return { ok: true, workspace, run, message: "This exact model operation was already reconciled. No provider call was started." };
    }
  }
  const resolvedDisposition: FleetModelResolution = lateDispatchCorrection ? "confirmed_dispatched_no_result" : disposition;
  if (operation.state !== "claimed" && operation.state !== "uncertain" && !lateDispatchCorrection) {
    return { ok: false, error: "The exact model operation is already settled. Refresh the run before making another choice." };
  }
  const step = run.plan[run.step];
  const consumedGrant = operation.approvalId && run.approvalHistory?.find(grant => grant.id === operation.approvalId);
  if (step?.tool !== "model" || !run.execution?.provider || operation.provider !== run.execution.provider
    || !consumedGrant || consumedGrant.state !== "consumed" || consumedGrant.tool !== "model" || consumedGrant.stepId !== step.id
    || run.stepResults?.some(result => result.stepId === step.id)) {
    return { ok: false, error: "The saved claim, provider, step or one-use approval no longer agrees. Keep the operation fenced and inspect the run." };
  }
  if (run.externalOperation?.state === "dispatching" || run.externalOperation?.state === "unknown") {
    return { ok: false, error: "A separate external operation is still unresolved. Reconcile that operation first." };
  }
  const confirmedDispatch = dispatchEvidence?.dispatched === true;
  const confirmedNotSent = dispatchEvidence?.outcome === "rejected_before_dispatch" && dispatchEvidence.dispatched === false;
  if (resolvedDisposition === "confirmed_not_sent" && confirmedDispatch) {
    return { ok: false, error: "The saved provider receipt records a dispatch. It cannot be reconciled as not sent." };
  }
  if (resolvedDisposition === "confirmed_dispatched_no_result" && confirmedNotSent) {
    return { ok: false, error: "The saved provider receipt confirms a pre-dispatch refusal. It cannot be reconciled as dispatched." };
  }
  if (operation.state === "claimed" && !confirmedDispatch && !confirmedNotSent) {
    const claimedAt = Date.parse(run.updatedAt);
    if (!Number.isFinite(claimedAt) || atMs - claimedAt < FLEET_MODEL_RECONCILIATION_DELAY_MS) {
      return { ok: false, error: "This model claim may still be running. Wait at least two minutes after its saved claim time, then refresh and check provider activity before reconciling." };
    }
  }

  const receiptCount = run.stepResults?.filter(result => result.tool === "model").length ?? 0;
  const persistedCount = run.persistent?.modelCallsUsed;
  const accountedCount = Math.max(receiptCount, typeof persistedCount === "number" && Number.isSafeInteger(persistedCount) && persistedCount >= 0 ? persistedCount : 0);
  const persistentIncludesClaim = !!run.persistent && operation.budgetCounted === true && accountedCount > receiptCount;
  const reconciledOperation: NonNullable<AgentRun["modelOperation"]> = {
    id: operation.id,
    provider: operation.provider,
    state: resolvedDisposition === "confirmed_not_sent" ? "reconciled_not_sent" : "reconciled_dispatched",
    ...(operation.model ? { model: operation.model } : {}),
    ...(operation.approvalId ? { approvalId: operation.approvalId } : {}),
    ...(resolvedDisposition === "confirmed_dispatched_no_result" && run.persistent ? { budgetCounted: true } : {}),
    reconciliation: { disposition: resolvedDisposition, at: now },
  };
  const modelOperation = reconciledOperation;
  let persistent = run.persistent;
  if (persistent) {
    const modelCallsUsed = resolvedDisposition === "confirmed_not_sent"
      ? Math.max(receiptCount, accountedCount - (persistentIncludesClaim ? 1 : 0))
      : modelCallsUsedForRun({ ...run, modelOperation: reconciledOperation });
    persistent = { ...persistent, modelCallsUsed, lastCheckpointAt: now };
  }
  const canceled = run.state === "canceled";
  const nextRun: AgentRun = {
    ...run,
    state: canceled ? "canceled" : resolvedDisposition === "confirmed_not_sent" ? "paused" : "failed",
    modelOperation,
    persistent,
    stopDispatchOutcome: resolvedDisposition === "confirmed_not_sent" ? (run.stepResults?.length ? "confirmed_result" : "not_dispatched") : undefined,
    pendingApproval: undefined,
    approvedActions: [],
    workerId: null,
    leaseUntil: null,
    updatedAt: now,
    error: lateDispatchCorrection
      ? "A later durable provider receipt confirms this model operation was dispatched. Its per-run call slot remains consumed; this run is closed without retry. Start a new run for another reviewed call."
      : resolvedDisposition === "confirmed_not_sent"
        ? "The owner reconciled this model operation as not sent. No call slot was consumed. Resume only to request fresh approval before another attempt."
        : "The owner reconciled this model operation as dispatched, but no usable reply was recovered. Its per-run call slot remains consumed; this run is closed without retry. Start a new run for another reviewed call.",
  };
  event(fleet, run.id, now, "model_outcome_reconciled", `${operationId} · ${resolvedDisposition}`, `model-reconciliation-${operationId}-${resolvedDisposition}`);
  const workspace = withFleet(ws, { ...fleet, runs: fleet.runs.map(item => item.id === run.id ? nextRun : item) });
  return { ok: true, workspace, run: nextRun, message: nextRun.error };
}
