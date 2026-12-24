import { z } from "zod";

/** Canonical allowlist used by persisted task/agent contracts. */
export const FLEET_TOOL_IDS = [
  "list_projects",
  "list_chats",
  "search_notes",
  "web_search",
  "browser",
  "gmail_read",
  "gmail_send",
  "model",
  "delegate",
] as const;

export const FleetToolSchema = z.enum(FLEET_TOOL_IDS);
export const AgentRunStateSchema = z.enum([
  "queued",
  "running",
  "waiting_approval",
  "waiting_external",
  "paused",
  "completed",
  "failed",
  "canceled",
  "cancel_requested",
]);

const NonBlankIdSchema = z.string().min(1).max(200).refine((value) => value.trim().length > 0);
const TimestampSchema = z.string().min(1).max(80);
const PlanStepIdSchema = z.string().min(1).max(40).refine((value) => !value.includes(":"));
const ModelTierSchema = z.enum(["Auto", "Fast", "Expert", "Heavy", "Build"]);
export const MAX_AGENT_CONCURRENT_RUNS = 4;
export const MAX_AGENT_DELEGATED_CHILDREN = 2;
export const MAX_AGENT_MODEL_CALLS = 8;
export const MAX_AGENT_PLAN_STEPS = 8;

/** User-authorized task input. Delegation is strictly one level deep. */
export const AgentTaskRequestSchema = z.object({
  agentId: NonBlankIdSchema,
  goal: z.string().trim().min(1).max(2_000),
  parentId: NonBlankIdSchema.nullable(),
  depth: z.number().int().min(0).max(1),
}).strict().refine((task) => (task.depth === 0) === (task.parentId === null), {
  message: "Root tasks have depth zero; delegated tasks must name their parent at depth one.",
});

/** Core task record contract; extra fields are retained by the compatibility store. */
export const AgentTaskRecordSchema = z.object({
  id: NonBlankIdSchema,
  agentId: NonBlankIdSchema,
  parentId: NonBlankIdSchema.nullable(),
  depth: z.number().int().min(0).max(1),
  goal: z.string().max(2_000),
  state: AgentRunStateSchema,
  step: z.number().int().min(0).max(20),
  maxSteps: z.number().int().min(1).max(20),
  plan: z.array(z.object({ id: PlanStepIdSchema, tool: FleetToolSchema }).passthrough()).max(MAX_AGENT_PLAN_STEPS),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
}).passthrough().refine((task) => (task.depth === 0) === (task.parentId === null), {
  message: "Root tasks have depth zero; delegated tasks must name their parent at depth one.",
});

/** Agent registry record, excluding credentials (which are never stored here). */
export const AgentDefinitionSchema = z.object({
  id: NonBlankIdSchema,
  templateId: z.string().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(400),
  role: z.string().min(1).max(40),
  instructions: z.string().max(2_000),
  version: z.number().int().min(1).max(1_000_000),
  tools: z.array(FleetToolSchema).min(1).max(12),
  projectId: z.string().min(1).max(160).refine((value) => value.trim().length > 0).nullable(),
  memory: z.enum(["off", "on"]),
  maxSteps: z.number().int().min(1).max(20),
  maxConcurrentRuns: z.number().int().min(1).max(MAX_AGENT_CONCURRENT_RUNS),
  maxDelegatedChildren: z.number().int().min(1).max(MAX_AGENT_DELEGATED_CHILDREN),
  maxModelCalls: z.number().int().min(0).max(MAX_AGENT_MODEL_CALLS),
  approval: z.enum(["ask", "automatic"]),
  archived: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  chatProvider: z.string().max(600).nullable().optional(),
  chatTier: ModelTierSchema.nullable().optional(),
  knowledge: z.string().max(100_000).optional(),
  knowledgeDocumentIds: z.array(NonBlankIdSchema).max(100).optional(),
  telegramUsername: z.string().max(32).optional(),
}).strict();

const StepInputSchema = z.object({
  url: z.string().max(2_000).optional(),
  accountId: z.string().max(200).optional(),
  connectionVersion: z.string().max(100).optional(),
  recipients: z.array(z.string().max(320)).max(50).optional(),
  subject: z.string().max(1_000).optional(),
  body: z.string().max(8_000).optional(),
}).strict();

/** A planned tool call is data only; dispatch policy still decides if it can run. */
export const FleetToolCallSchema = z.object({
  id: PlanStepIdSchema,
  title: z.string().max(160),
  tool: FleetToolSchema,
  dependsOn: z.array(PlanStepIdSchema).max(MAX_AGENT_PLAN_STEPS),
  need: z.enum(["none", "search", "browser", "gmail", "model"]),
  input: StepInputSchema.optional(),
  selection: z.enum(["goal", "template"]).optional(),
  inputFrom: z.object({
    stepId: PlanStepIdSchema,
    field: z.enum(["output", "recordIds"]),
  }).strict().optional(),
}).strict();

/** One-use authorization bound to the exact operation and destination. */
export const RunApprovalSchema = z.object({
  id: NonBlankIdSchema,
  tool: FleetToolSchema,
  stepId: PlanStepIdSchema,
  binding: z.string().min(1).max(140_000),
  destination: z.string().max(2_000),
  requestedAt: TimestampSchema.refine((value) => Number.isFinite(Date.parse(value))),
  expiresAt: TimestampSchema.refine((value) => Number.isFinite(Date.parse(value))),
  state: z.enum(["requested", "granted", "consumed", "expired", "revoked", "superseded"]),
  updatedAt: TimestampSchema.refine((value) => Number.isFinite(Date.parse(value))),
  batchId: NonBlankIdSchema.optional(),
}).strict();

const SourceEvidenceSchema = z.object({
  id: z.string().max(300),
  title: z.string().max(300),
  url: z.string().max(2_000),
  excerpt: z.string().max(2_000).optional(),
}).strict();

const ProviderReceiptSchema = z.object({
  provider: z.string().max(300).optional(),
  model: z.string().max(200).optional(),
  accountId: z.string().max(200).optional(),
  operationId: z.string().max(300).optional(),
}).strict();

/** Sanitized result evidence; it records outputs, not truth or objective completion. */
export const FleetStepResultSchema = z.object({
  output: z.string().max(4_000).optional(),
  recordIds: z.array(z.string().max(200)).max(100).optional(),
  id: z.string().min(1).max(300).refine((value) => value.trim().length > 0),
  stepId: PlanStepIdSchema,
  tool: FleetToolSchema,
  at: TimestampSchema,
  status: z.enum(["success", "empty"]),
  text: z.string().max(20_000),
  originalLength: z.number().int().min(0).max(1_000_000_000),
  truncated: z.boolean(),
  sources: z.array(SourceEvidenceSchema).max(30),
  receipt: ProviderReceiptSchema.optional(),
}).strict();

export const RunVerificationSchema = z.object({
  state: z.enum(["unverified", "verified", "not_met"]),
  detail: z.string().max(500),
}).strict();

/** Even a completed execution receipt cannot assert that its objective was met. */
export const RunCompletionSchema = z.object({
  execution: z.enum(["finished", "budget_exhausted", "no_results"]),
  objective: z.literal("unverified"),
  evidence: z.array(z.string().max(2_000)).max(20),
}).strict();

export const ExternalOperationReconciliationSchema = z.object({
  disposition: z.enum(["confirmed_not_sent", "confirmed_dispatched_no_result"]),
  at: TimestampSchema.refine((value) => Number.isFinite(Date.parse(value))),
}).strict();

export const ExternalOperationEvidenceSchema = z.object({
  id: z.string().max(200),
  stepId: PlanStepIdSchema,
  state: z.enum(["dispatching", "succeeded", "failed", "unknown", "not_sent", "reconciled_not_sent", "reconciled_dispatched"]),
  // Older persisted operations may lack a timestamp; preserve them conservatively.
  startedAt: z.string().max(80),
  finishedAt: z.string().max(80).optional(),
  reconciliation: ExternalOperationReconciliationSchema.optional(),
}).strict().superRefine((operation, context) => {
  if (operation.state === "reconciled_not_sent" && operation.reconciliation?.disposition !== "confirmed_not_sent"
    || operation.state === "reconciled_dispatched" && operation.reconciliation?.disposition !== "confirmed_dispatched_no_result"
    || operation.reconciliation && operation.state !== "reconciled_not_sent" && operation.state !== "reconciled_dispatched") {
    context.addIssue({ code: "custom", path: ["reconciliation"], message: "External reconciliation evidence must match the settled operation state." });
  }
});

/** Run evidence is versioned separately from mutable execution state. */
export const AgentRunEvidenceSchema = z.object({
  version: z.literal(1),
  runId: NonBlankIdSchema,
  stepResults: z.array(FleetStepResultSchema).max(20),
  verification: RunVerificationSchema.optional(),
  completion: RunCompletionSchema.optional(),
  externalOperation: ExternalOperationEvidenceSchema.optional(),
}).strict().superRefine((evidence, context) => {
  const seenSteps = new Set<string>();
  const seenIdentities = new Set<string>();
  evidence.stepResults.forEach((result, index) => {
    if (result.id !== `${evidence.runId}:${result.stepId}`) {
      context.addIssue({ code: "custom", path: ["stepResults", index, "id"], message: "Step result identity must bind to its owning run and step." });
    }
    if (seenSteps.has(result.stepId)) {
      context.addIssue({ code: "custom", path: ["stepResults", index, "stepId"], message: "Only one step result may claim a plan step." });
    }
    if (seenIdentities.has(result.id)) {
      context.addIssue({ code: "custom", path: ["stepResults", index, "id"], message: "Step result identities must be unique." });
    }
    seenSteps.add(result.stepId);
    seenIdentities.add(result.id);
  });
});

export type AgentTaskRequest = z.infer<typeof AgentTaskRequestSchema>;
export type FleetToolCall = z.infer<typeof FleetToolCallSchema>;
export type ValidatedRunApproval = z.infer<typeof RunApprovalSchema>;
export type ValidatedFleetStepResult = z.infer<typeof FleetStepResultSchema>;
export type AgentRunEvidence = z.infer<typeof AgentRunEvidenceSchema>;
