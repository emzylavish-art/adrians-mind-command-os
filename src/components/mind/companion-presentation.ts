export type CompanionState = {
  ok?: boolean;
  agents?: { id: string; label: string; lastSeenAt: string }[];
  onlineAgentIds?: string[];
  hostedBuild?: { id: string; label: string; online: boolean; ready: boolean } | null;
  detail?: string;
  error?: string;
};

/** Only a successful, well-formed status response is evidence of device presence. */
export function parseCompanionStatus(httpOk: boolean, value: unknown): CompanionState {
  const unavailable: CompanionState = { ok: false, error: "Companion status could not be verified." };
  if (!httpOk || !value || typeof value !== "object") return unavailable;
  const data = value as Record<string, unknown>;
  if (data.ok !== true || !Array.isArray(data.onlineAgentIds) || !data.onlineAgentIds.every(id => typeof id === "string")) return unavailable;
  if (!Array.isArray(data.agents) || !data.agents.every(agent => agent && typeof agent === "object" && typeof agent.id === "string" && typeof agent.label === "string" && typeof agent.lastSeenAt === "string")) return unavailable;
  const agentIds = new Set(data.agents.map(agent => agent.id));
  if (!data.onlineAgentIds.every(id => agentIds.has(id))) return unavailable;
  const hosted = data.hostedBuild;
  if (hosted !== null && hosted !== undefined && (typeof hosted !== "object" || typeof (hosted as Record<string, unknown>).id !== "string" || typeof (hosted as Record<string, unknown>).label !== "string" || typeof (hosted as Record<string, unknown>).online !== "boolean" || typeof (hosted as Record<string, unknown>).ready !== "boolean" || ((hosted as Record<string, unknown>).ready === true && (hosted as Record<string, unknown>).online !== true))) return unavailable;
  return {
    ok: true,
    agents: data.agents as CompanionState["agents"],
    onlineAgentIds: data.onlineAgentIds as string[],
    hostedBuild: hosted as CompanionState["hostedBuild"],
    detail: typeof data.detail === "string" ? data.detail : undefined,
  };
}

export function companionStatusLabel(state: CompanionState): { detail: string; badge: string; online: boolean } {
  if (state.ok === undefined) return { detail: "Checking paired Build agent status. Account files can be opened in the editor, subject to access.", badge: "Checking status", online: false };
  if (state.ok !== true || !Array.isArray(state.onlineAgentIds)) return { detail: "Paired Build agent status could not be confirmed. Account files can be opened in the editor, subject to access.", badge: "Status unavailable", online: false };
  if (state.onlineAgentIds.length) return { detail: "A paired Build agent was reported online at the last check. Availability may change.", badge: "Reported online", online: true };
  return { detail: "No paired Build agent was reported online at the last check. Account files can be opened in the editor, subject to access.", badge: "No agent reported online", online: false };
}
