import { createHash, randomUUID } from "node:crypto";
import type { SkillRecord } from "./registry.ts";
import type { SkillForgeEventStatus } from "../skill-forge.server.ts";

export type SkillExecutionResult = {
  status: "completed" | "failed" | "unavailable" | "awaiting_approval" | "denied";
  ok: boolean;
  taskId: string;
  eventIds: string[];
  text: string;
  result?: unknown;
};
export type SkillExecutionEvent = { taskId: string; eventId: string; skillId: string; source: string; status: SkillForgeEventStatus; at: string; detail: Record<string, unknown> };
export type SkillBrokerDependencies = {
  loadSkill: (ownerId: string, skillId: string) => Promise<SkillRecord | null>;
  grantedScopes: (ownerId: string, skillId: string) => Promise<ReadonlySet<string>>;
  isHalted: (ownerId: string) => Promise<boolean>;
  hasApproval: (input: { ownerId: string; skillId: string; approvalId?: string; actionHash: string }) => Promise<boolean>;
  /** Atomically consumes a required approval and persists the running event. */
  beginExecution?: (input: { event: SkillExecutionEvent; approval?: { ownerId: string; skillId: string; approvalId?: string; actionHash: string } }) => Promise<boolean>;
  workerAvailable: (skill: SkillRecord) => Promise<boolean>;
  execute: (input: { ownerId: string; skill: SkillRecord; args: Record<string, unknown>; taskId: string }) => Promise<{ ok: boolean; text: string; evidence?: Record<string, unknown>; data?: unknown }>;
  emitEvent: (event: SkillExecutionEvent) => Promise<void>;
  now?: () => Date;
  taskId?: string;
};

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function skillActionHash(skillId: string, args: Record<string, unknown>): string {
  return digest(`${skillId}\n${stableJson(args)}`);
}

export async function invokeSkillThroughBroker(input: { ownerId: string; skillId: string; args?: Record<string, unknown>; approvalId?: string }, deps: SkillBrokerDependencies): Promise<SkillExecutionResult> {
  const taskId = deps.taskId ?? randomUUID();
  const eventIds: string[] = [];
  const now = () => (deps.now?.() ?? new Date()).toISOString();
  const emit = async (skillId: string, source: string, status: SkillForgeEventStatus, detail: Record<string, unknown> = {}) => {
    const event = { taskId, eventId: randomUUID(), skillId, source, status, at: now(), detail };
    await deps.emitEvent(event);
    eventIds.push(event.eventId);
  };
  const args = input.args ?? {};
  if (!input.ownerId || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(input.skillId) || !args || typeof args !== "object" || Array.isArray(args)) {
    return { status: "denied", ok: false, taskId, eventIds, text: "The Skill Forge request is invalid. Nothing ran." };
  }
  let argsBytes: number;
  try {
    argsBytes = Buffer.byteLength(JSON.stringify(args), "utf8");
  } catch {
    return { status: "denied", ok: false, taskId, eventIds, text: "The skill input could not be safely encoded. Nothing ran." };
  }
  if (argsBytes > 32_000) return { status: "denied", ok: false, taskId, eventIds, text: "The skill input exceeds the safe request limit. Nothing ran." };
  const skill = await deps.loadSkill(input.ownerId, input.skillId);
  if (!skill) return { status: "denied", ok: false, taskId, eventIds, text: "This skill is not in the owner catalog. Nothing ran." };
  if (!skill.enabled || skill.reviewStatus !== "accepted") {
    await emit(skill.id, "skill-broker", "failed", { reason: "disabled_or_unreviewed" });
    return { status: "denied", ok: false, taskId, eventIds, text: "This skill is disabled or awaiting owner review. Nothing ran." };
  }
  if (await deps.isHalted(input.ownerId)) {
    await emit(skill.id, "skill-broker", "failed", { reason: "emergency_stop" });
    return { status: "denied", ok: false, taskId, eventIds, text: "Emergency stop is on or unavailable. Nothing ran." };
  }
  const granted = await deps.grantedScopes(input.ownerId, skill.id);
  const missing = skill.permissionScope.filter((scope) => !granted.has(scope));
  if (missing.length) {
    await emit(skill.id, "skill-broker", "failed", { reason: "scope_not_granted", missingScopes: missing });
    return { status: "denied", ok: false, taskId, eventIds, text: "Owner permission is missing for this skill scope. Nothing ran." };
  }
  const actionHash = skillActionHash(skill.id, args);
  if (skill.endpoint.kind === "link") {
    await emit(skill.id, "skill-broker", "unavailable", { reason: "link_only", sourceUrl: skill.endpoint.url });
    return { status: "unavailable", ok: false, taskId, eventIds, text: "This catalog entry is link-only; no executable adapter is registered. Nothing ran." };
  }
  if (skill.endpoint.kind === "http") {
    await emit(skill.id, "skill-broker", "unavailable", { reason: "unregistered_http_adapter" });
    return { status: "unavailable", ok: false, taskId, eventIds, text: "No approved HTTP adapter is registered for this skill. The endpoint was not contacted." };
  }
  if (skill.endpoint.kind === "mcp" && (!skill.endpoint.serverId || !skill.endpoint.toolName)) {
    await emit(skill.id, "skill-broker", "unavailable", { reason: "mcp_binding_missing" });
    return { status: "unavailable", ok: false, taskId, eventIds, text: "This skill has no owner-configured MCP server and tool binding. Nothing ran." };
  }
  if (skill.endpoint.kind === "native" && skill.endpoint.adapterId !== "managed-browser") {
    await emit(skill.id, "skill-broker", "unavailable", { reason: "native_adapter_missing" });
    return { status: "unavailable", ok: false, taskId, eventIds, text: "No trusted native adapter is registered for this skill. Nothing ran." };
  }
  if (!await deps.workerAvailable(skill)) {
    const browser = skill.category === "browser" || skill.endpoint.kind === "native";
    await emit(skill.id, browser ? "browser-worker" : "mcp-broker", "unavailable", { reason: browser ? "worker_unavailable" : "registered_tool_unavailable" });
    return { status: "unavailable", ok: false, taskId, eventIds, text: browser ? "The browser worker is not provisioned or reachable. No browser action was simulated." : "The exact enabled owner MCP tool is not currently available. Nothing ran." };
  }
  const requiresApproval = skill.risk === "high" || skill.risk === "critical";
  const approval = { ownerId: input.ownerId, skillId: skill.id, approvalId: input.approvalId, actionHash };
  const source = skill.category === "browser" || skill.endpoint.kind === "native" ? "browser-worker" : "mcp-broker";
  if (deps.beginExecution) {
    const event: SkillExecutionEvent = { taskId, eventId: randomUUID(), skillId: skill.id, source, status: "running", at: now(), detail: { action: "dispatch" } };
    const started = await deps.beginExecution({ event, ...(requiresApproval ? { approval } : {}) });
    if (!started) {
      await emit(skill.id, "skill-broker", "awaiting_approval", { risk: skill.risk, actionHash });
      return { status: "awaiting_approval", ok: false, taskId, eventIds, text: "This exact skill action requires a current owner approval. Nothing ran." };
    }
    eventIds.push(event.eventId);
  } else {
    if (requiresApproval && !await deps.hasApproval(approval)) {
      await emit(skill.id, "skill-broker", "awaiting_approval", { risk: skill.risk, actionHash });
      return { status: "awaiting_approval", ok: false, taskId, eventIds, text: "This exact skill action requires a current owner approval. Nothing ran." };
    }
    await emit(skill.id, source, "running", { action: "dispatch" });
  }
  let adapterResult: Awaited<ReturnType<SkillBrokerDependencies["execute"]>>;
  try {
    adapterResult = await deps.execute({ ownerId: input.ownerId, skill, args, taskId });
  } catch (error) {
    try { await emit(skill.id, source, "failed", { reason: error instanceof Error ? error.name : "adapter_error" }); } catch { /* keep adapter outcome truthful if audit storage is unavailable */ }
    return { status: "failed", ok: false, taskId, eventIds, text: "The registered adapter returned an error. Nothing was reported as successful." };
  }

  const status = adapterResult.ok ? "completed" : "failed";
  let text = adapterResult.text;
  try {
    await emit(skill.id, source, status, { ...(adapterResult.evidence ?? {}), outcome: adapterResult.ok ? "adapter_returned_ok" : "adapter_returned_error" });
  } catch {
    text += adapterResult.ok
      ? " The adapter completed, but its completion event could not be saved."
      : " The adapter failed, and its failure event could not be saved.";
  }
  return { status, ok: adapterResult.ok, taskId, eventIds, text, result: adapterResult.data ?? adapterResult.evidence };
}
