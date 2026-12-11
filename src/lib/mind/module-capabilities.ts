export const MIND_MODULES = [
  "projects", "agents", "build", "research", "files", "integrations",
  "memory", "scheduled", "notifications", "browser", "voice", "media",
] as const;

export type MindModule = typeof MIND_MODULES[number];
export type CapabilityPermission =
  | "read_only"
  | "requires_confirmation"
  | "external_effect"
  | "destructive"
  | "credential_change"
  | "device_control";
export type CapabilityReadiness = "ready" | "requires_confirmation" | "unavailable" | "planned";

export type CapabilityDescriptor = {
  id: string;
  module: MindModule;
  operation: string;
  label: string;
  description: string;
  inputSchema: object;
  outputSchema: object;
  permission: CapabilityPermission;
  readiness: CapabilityReadiness;
  sideEffects: readonly string[];
  connectionRevision?: string;
  operationRevision?: string;
};

export type CapabilityExecutor = (args: Record<string, unknown>, signal: AbortSignal) => Promise<{ ok: boolean; text: string }>;
export type CapabilityRegistration = CapabilityDescriptor & { execute?: CapabilityExecutor };
export type ExecutableCapability = CapabilityDescriptor & { execute: CapabilityExecutor };

export type AgentCapabilityMetadata = Omit<CapabilityDescriptor, "inputSchema" | "outputSchema">;

export type RegisteredAgentTool = {
  name: string;
  description: string;
  parameters: object;
  capability: AgentCapabilityMetadata;
  run: (args: Record<string, unknown>, signal: AbortSignal) => Promise<{ ok: boolean; text: string }>;
};

function publicMetadata(capability: ExecutableCapability): AgentCapabilityMetadata {
  return {
    id: capability.id,
    module: capability.module,
    operation: capability.operation,
    label: capability.label,
    description: capability.description,
    permission: capability.permission,
    readiness: capability.readiness,
    sideEffects: [...capability.sideEffects],
    ...(capability.connectionRevision ? { connectionRevision: capability.connectionRevision } : {}),
    ...(capability.operationRevision ? { operationRevision: capability.operationRevision } : {}),
  };
}

export function createModuleCapabilityRegistry(initial: readonly CapabilityRegistration[] = []) {
  const entries = new Map<string, CapabilityRegistration>();

  const register = (capability: CapabilityRegistration): void => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(capability.id)) {
      throw new Error("Capability id is invalid.");
    }
    if (!MIND_MODULES.includes(capability.module)) throw new Error("Capability module is not registered.");
    if (!capability.operation.trim() || !capability.label.trim() || !capability.description.trim()) {
      throw new Error("Capability operation, label and description are required.");
    }
    if (entries.has(capability.id)) throw new Error(`Duplicate capability id: ${capability.id}`);
    if (capability.permission === "read_only" && capability.sideEffects.length > 0) {
      throw new Error("A read-only capability cannot declare side effects.");
    }
    if (capability.readiness === "ready" && typeof capability.execute !== "function") {
      throw new Error("A ready capability requires an executable handler.");
    }
    if (capability.permission === "read_only" && capability.readiness === "ready" &&
        (!capability.connectionRevision || !capability.operationRevision) && capability.module === "integrations") {
      throw new Error("A ready integration read capability requires current connection and operation revisions.");
    }
    entries.set(capability.id, capability);
  };

  for (const capability of initial) register(capability);

  const list = (filter: { module?: MindModule; readiness?: CapabilityReadiness } = {}): CapabilityDescriptor[] =>
    [...entries.values()]
      .filter(item => (!filter.module || item.module === filter.module) &&
        (!filter.readiness || item.readiness === filter.readiness))
      .sort((a, b) => a.module.localeCompare(b.module) || a.label.localeCompare(b.label))
      .map(item => ({
        id: item.id,
        module: item.module,
        operation: item.operation,
        label: item.label,
        description: item.description,
        inputSchema: item.inputSchema,
        outputSchema: item.outputSchema,
        permission: item.permission,
        readiness: item.readiness,
        sideEffects: [...item.sideEffects],
        ...(item.connectionRevision ? { connectionRevision: item.connectionRevision } : {}),
        ...(item.operationRevision ? { operationRevision: item.operationRevision } : {}),
      }));

  const agentTools = (): RegisteredAgentTool[] =>
    [...entries.values()]
      .filter((item): item is ExecutableCapability =>
      item.permission === "read_only" && item.readiness === "ready" && typeof item.execute === "function")
      .map(item => ({
        name: item.id,
        description: `${item.label}: ${item.description}`.slice(0, 240),
        parameters: item.inputSchema,
        capability: publicMetadata(item),
        run: item.execute,
      }));

  return { register, list, agentTools };
}
